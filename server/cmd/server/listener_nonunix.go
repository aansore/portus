//go:build !unix

package main

import "syscall"

func v6OnlyControl(_, _ string, _ syscall.RawConn) error {
	return nil
}
