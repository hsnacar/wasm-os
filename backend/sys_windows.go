//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
)

func readDiskInfo(_ string) (usedGB float64, totalGB float64, pct float64) {
	return 0, 0, 0
}

func statUidGid(_ os.FileInfo) (uid uint32, gid uint32, ok bool) {
	return 0, 0, false
}

func setCmdCredential(_ *exec.Cmd, _, _ int) {}

func startTermPTY(_ *exec.Cmd, _, _ uint16) (*os.File, error) {
	return nil, fmt.Errorf("local interactive PTY requires Linux/macOS; connect to a Linux VPS via SSH tunnel")
}

func resizeTermPTY(_ *os.File, _, _ uint16) {}
