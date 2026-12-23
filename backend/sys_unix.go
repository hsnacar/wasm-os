//go:build !windows

package main

import (
	"os"
	"os/exec"
	"syscall"

	"github.com/creack/pty"
)

func readDiskInfo(path string) (usedGB float64, totalGB float64, pct float64) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil || st.Blocks == 0 {
		return 0, 0, 0
	}
	totalBytes := float64(st.Blocks) * float64(st.Bsize)
	availBytes := float64(st.Bavail) * float64(st.Bsize)
	usedBytes := totalBytes - availBytes
	gb := 1024.0 * 1024.0 * 1024.0
	return usedBytes / gb, totalBytes / gb, (usedBytes / totalBytes) * 100.0
}

func statUidGid(info os.FileInfo) (uid uint32, gid uint32, ok bool) {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, 0, false
	}
	return st.Uid, st.Gid, true
}

func setCmdCredential(cmd *exec.Cmd, uid, gid int) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Credential: &syscall.Credential{
			Uid: uint32(uid),
			Gid: uint32(gid),
		},
	}
}

func startTermPTY(cmd *exec.Cmd, cols, rows uint16) (*os.File, error) {
	return pty.StartWithSize(cmd, &pty.Winsize{Cols: cols, Rows: rows})
}

func resizeTermPTY(ptmx *os.File, cols, rows uint16) {
	_ = pty.Setsize(ptmx, &pty.Winsize{Cols: cols, Rows: rows})
}
