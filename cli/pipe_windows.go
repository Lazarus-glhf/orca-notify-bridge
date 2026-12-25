package main

import (
	"context"
	"fmt"
	"net"
	"os"
	"time"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

// Exactly one opted-in Orca instance per Windows account and desktop session.
func endpoint() (string, string, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", "", err
	}
	var session uint32
	if err = windows.ProcessIdToSessionId(uint32(os.Getpid()), &session); err != nil {
		return "", "", err
	}
	sid := user.User.Sid.String()
	return fmt.Sprintf(`\\.\pipe\OrcaNotifyBridge-v1-%s-%d`, sid, session), "D:P(A;;GA;;;" + sid + ")", nil
}

func listen() (net.Listener, error) {
	path, acl, err := endpoint()
	if err != nil {
		return nil, err
	}
	// go-winio creates the first instance exclusively and rejects remote clients.
	return winio.ListenPipe(path, &winio.PipeConfig{SecurityDescriptor: acl, InputBufferSize: 4096, OutputBufferSize: 4096})
}

func dial() (net.Conn, error) {
	path, _, err := endpoint()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
	defer cancel()
	return winio.DialPipeContext(ctx, path)
}
