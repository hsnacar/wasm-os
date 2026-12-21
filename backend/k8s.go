package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var validK8sNameRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`)

type k8sPodInfo struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Phase     string `json:"phase"`
	Ready     string `json:"ready"`
	Restarts  int    `json:"restarts"`
	Node      string `json:"node"`
}

type k8sDeploymentInfo struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Ready     int    `json:"ready"`
	Replicas  int    `json:"replicas"`
}

type k8sNodeInfo struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}

func runKubectl(timeout time.Duration, args ...string) (string, error) {
	return runCmdOut(timeout, "kubectl", args...)
}

func parseK8sPodsJSON(raw []byte) []k8sPodInfo {
	var doc struct {
		Items []struct {
			Metadata struct {
				Name      string `json:"name"`
				Namespace string `json:"namespace"`
			} `json:"metadata"`
			Spec struct {
				NodeName string `json:"nodeName"`
			} `json:"spec"`
			Status struct {
				Phase             string `json:"phase"`
				ContainerStatuses []struct {
					Ready        bool `json:"ready"`
					RestartCount int  `json:"restartCount"`
				} `json:"containerStatuses"`
			} `json:"status"`
		} `json:"items"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		return []k8sPodInfo{}
	}
	out := make([]k8sPodInfo, 0, len(doc.Items))
	for _, it := range doc.Items {
		readyCnt := 0
		restarts := 0
		totalCnt := len(it.Status.ContainerStatuses)
		for _, cs := range it.Status.ContainerStatuses {
			if cs.Ready {
				readyCnt++
			}
			restarts += cs.RestartCount
		}
		out = append(out, k8sPodInfo{
			Namespace: it.Metadata.Namespace,
			Name:      it.Metadata.Name,
			Phase:     it.Status.Phase,
			Ready:     fmt.Sprintf("%d/%d", readyCnt, totalCnt),
			Restarts:  restarts,
			Node:      it.Spec.NodeName,
		})
	}
	return out
}

func handleK8sStatus(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false, "pods": []k8sPodInfo{}})
		return
	}
	if _, err := exec.LookPath("kubectl"); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"installed": false, "pods": []k8sPodInfo{}})
		return
	}

	ns := strings.TrimSpace(r.URL.Query().Get("namespace"))
	nsArgs := []string{"-A"}
	if ns != "" && validK8sNameRe.MatchString(ns) {
		nsArgs = []string{"-n", ns}
	}

	podsRaw, err := runKubectl(5*time.Second, append([]string{"get", "pods", "-o", "json"}, nsArgs...)...)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"installed": true,
			"connected": false,
			"pods":      []k8sPodInfo{},
			"error":     strings.TrimSpace(podsRaw),
		})
		return
	}
	pods := parseK8sPodsJSON([]byte(podsRaw))

	// Deployments
	deps := []k8sDeploymentInfo{}
	if depRaw, derr := runKubectl(4*time.Second, append([]string{"get", "deployments", "-o", "json"}, nsArgs...)...); derr == nil {
		var ddoc struct {
			Items []struct {
				Metadata struct {
					Name      string `json:"name"`
					Namespace string `json:"namespace"`
				} `json:"metadata"`
				Spec struct {
					Replicas int `json:"replicas"`
				} `json:"spec"`
				Status struct {
					ReadyReplicas int `json:"readyReplicas"`
				} `json:"status"`
			} `json:"items"`
		}
		if json.Unmarshal([]byte(depRaw), &ddoc) == nil {
			for _, it := range ddoc.Items {
				deps = append(deps, k8sDeploymentInfo{
					Namespace: it.Metadata.Namespace,
					Name:      it.Metadata.Name,
					Ready:     it.Status.ReadyReplicas,
					Replicas:  it.Spec.Replicas,
				})
			}
		}
	}

	// Nodes
	nodes := []k8sNodeInfo{}
	if nRaw, nerr := runKubectl(4*time.Second, "get", "nodes", "-o", "json"); nerr == nil {
		var ndoc struct {
			Items []struct {
				Metadata struct {
					Name string `json:"name"`
				} `json:"metadata"`
				Status struct {
					Conditions []struct {
						Type   string `json:"type"`
						Status string `json:"status"`
					} `json:"conditions"`
				} `json:"status"`
			} `json:"items"`
		}
		if json.Unmarshal([]byte(nRaw), &ndoc) == nil {
			for _, it := range ndoc.Items {
				st := "Unknown"
				for _, c := range it.Status.Conditions {
					if c.Type == "Ready" {
						if c.Status == "True" {
							st = "Ready"
						} else {
							st = "NotReady"
						}
					}
				}
				nodes = append(nodes, k8sNodeInfo{Name: it.Metadata.Name, Status: st})
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"installed":   true,
		"connected":   true,
		"pods":        pods,
		"deployments": deps,
		"nodes":       nodes,
	})
}

func handleK8sAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	var req struct {
		Action    string `json:"action"` // delete_pod | rollout_restart | scale
		Namespace string `json:"namespace"`
		Name      string `json:"name"`
		Replicas  int    `json:"replicas"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 16*1024)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON")
		return
	}
	ns := strings.TrimSpace(req.Namespace)
	if ns == "" {
		ns = "default"
	}
	name := strings.TrimSpace(req.Name)
	if !validK8sNameRe.MatchString(ns) || !validK8sNameRe.MatchString(name) {
		writeErr(w, http.StatusBadRequest, "invalid namespace or resource name")
		return
	}

	var args []string
	switch req.Action {
	case "delete_pod":
		args = []string{"delete", "pod", name, "-n", ns}
	case "rollout_restart":
		args = []string{"rollout", "restart", "deployment/" + name, "-n", ns}
	case "scale":
		if req.Replicas < 0 || req.Replicas > 50 {
			writeErr(w, http.StatusBadRequest, "replicas must be 0-50")
			return
		}
		args = []string{"scale", "deployment/" + name, fmt.Sprintf("--replicas=%d", req.Replicas), "-n", ns}
	default:
		writeErr(w, http.StatusBadRequest, "unsupported k8s action")
		return
	}
	out, err := runKubectl(15*time.Second, args...)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, strings.TrimSpace(out))
		return
	}
	logAudit(r, "k8s_"+req.Action, ns+"/"+name, "")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": strings.TrimSpace(out)})
}

func handleK8sLogs(w http.ResponseWriter, r *http.Request) {
	if !isEffectiveSuperUser(r) {
		writeErr(w, http.StatusForbidden, "superuser privileges required")
		return
	}
	ns := strings.TrimSpace(r.URL.Query().Get("namespace"))
	if ns == "" {
		ns = "default"
	}
	pod := strings.TrimSpace(r.URL.Query().Get("pod"))
	if !validK8sNameRe.MatchString(ns) || !validK8sNameRe.MatchString(pod) {
		writeErr(w, http.StatusBadRequest, "invalid namespace or pod name")
		return
	}
	out, err := runKubectl(5*time.Second, "logs", "--tail=120", pod, "-n", ns)
	if err != nil && strings.TrimSpace(out) == "" {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pod": pod, "logs": out})
}
