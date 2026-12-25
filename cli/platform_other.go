//go:build !windows

package main

import "net"

// Protocol tests use net.Pipe on non-Windows systems. No alternate network listener.
func listen() (net.Listener, error) { return nil, invalid }
func dial() (net.Conn, error)       { return nil, invalid }
func manage(string) error           { return invalid }
