package main

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/binary"
	"fmt"
	"io"
	"log"
	"net"
	"os/exec"
	"sync"

	"golang.org/x/crypto/ssh"
)

func main() {
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if c.User() == "ubuntu" && string(pass) == "ubuntu" {
				return nil, nil
			}
			return nil, fmt.Errorf("rejected")
		},
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		log.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		log.Fatal(err)
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "0.0.0.0:22")
	if err != nil {
		log.Fatal(err)
	}
	log.Println("test-vps SSH server listening on :22 (user=ubuntu)")

	for {
		conn, err := ln.Accept()
		if err != nil {
			continue
		}
		go handleConn(conn, cfg)
	}
}

func handleConn(nc net.Conn, cfg *ssh.ServerConfig) {
	_, chans, reqs, err := ssh.NewServerConn(nc, cfg)
	if err != nil {
		return
	}
	go ssh.DiscardRequests(reqs)

	for newCh := range chans {
		switch newCh.ChannelType() {
		case "session":
			ch, requests, err := newCh.Accept()
			if err != nil {
				continue
			}
			go handleSession(ch, requests)
		case "direct-tcpip":
			var d struct {
				DestHost string
				DestPort uint32
				OrigHost string
				OrigPort uint32
			}
			if err := ssh.Unmarshal(newCh.ExtraData(), &d); err != nil {
				_ = newCh.Reject(ssh.UnknownChannelType, "bad payload")
				continue
			}
			target, err := net.Dial("tcp", net.JoinHostPort(d.DestHost, fmt.Sprintf("%d", d.DestPort)))
			if err != nil {
				_ = newCh.Reject(ssh.ConnectionFailed, err.Error())
				continue
			}
			ch, reqs, err := newCh.Accept()
			if err != nil {
				_ = target.Close()
				continue
			}
			go ssh.DiscardRequests(reqs)
			var wg sync.WaitGroup
			wg.Add(2)
			go func() { defer wg.Done(); _, _ = io.Copy(target, ch); _ = target.Close() }()
			go func() { defer wg.Done(); _, _ = io.Copy(ch, target); _ = ch.Close() }()
			go func() { wg.Wait() }()
		default:
			_ = newCh.Reject(ssh.UnknownChannelType, "unsupported")
		}
	}
}

func handleSession(ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer ch.Close()
	for req := range reqs {
		if req.Type != "exec" {
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
			continue
		}
		if len(req.Payload) < 4 {
			_ = req.Reply(false, nil)
			return
		}
		l := binary.BigEndian.Uint32(req.Payload[:4])
		cmdStr := string(req.Payload[4 : 4+l])
		_ = req.Reply(true, nil)

		cmd := exec.Command("sh", "-c", cmdStr)
		cmd.Stdin = ch
		cmd.Stdout = ch
		cmd.Stderr = ch.Stderr()
		err := cmd.Run()
		code := uint32(0)
		if err != nil {
			code = 1
		}
		status := make([]byte, 4)
		binary.BigEndian.PutUint32(status, code)
		_, _ = ch.SendRequest("exit-status", false, status)
		return
	}
}
