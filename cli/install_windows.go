package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func broadcast() {
	// Let Explorer pick up the user PATH for future processes.
	msg, _ := windows.UTF16PtrFromString("Environment")
	send := windows.NewLazySystemDLL("user32.dll").NewProc("SendMessageTimeoutW")
	send.Call(0xffff, 0x1a, 0, uintptr(unsafe.Pointer(msg)), 2, 250, 0)
}

func replaceFile(dest string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(dest), ".notify-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), dest)
}

func manage(action string) error {
	base, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return err
	}
	dir := filepath.Join(base, "OrcaNotifyBridge")
	if strings.ContainsAny(dir, ";%") {
		return invalid
	}
	dest := filepath.Join(dir, "orca-notify.exe")
	marker := filepath.Join(dir, "install-v1.txt")
	exe, err := os.Executable()
	if err != nil || strings.EqualFold(exe, dest) && action != "--installed" {
		return invalid
	}
	if action == "--install" {
		if err = os.MkdirAll(dir, 0700); err != nil {
			return err
		}
	}
	info, err := os.Lstat(dir)
	if os.IsNotExist(err) && action == "--uninstall" {
		return nil
	}
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return invalid
	}
	// Only overwrite or remove the exact binary recorded by our installer.
	record, err := os.ReadFile(marker)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	previous, err := os.ReadFile(dest)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	owned := bytes.HasPrefix(record, []byte("added\n"))
	if previous != nil && !bytes.Equal(record, installRecord(previous, owned)) {
		return invalid
	}
	// A removed executable can be repaired without replacing another program.
	if previous == nil && record != nil && action != "--install" {
		return invalid
	}
	if action == "--uninstall" && previous == nil {
		return nil
	}
	access := uint32(registry.QUERY_VALUE)
	if action != "--installed" {
		access |= registry.SET_VALUE
	}
	key, err := registry.OpenKey(registry.CURRENT_USER, `Environment`, access)
	if err != nil {
		return err
	}
	defer key.Close()
	path, kind, err := key.GetStringValue("Path")
	if err == registry.ErrNotExist {
		kind = registry.EXPAND_SZ
	} else if err != nil {
		return err
	}
	if kind != registry.SZ && kind != registry.EXPAND_SZ {
		return invalid
	}
	next, found := updatePath(path, dir, action == "--uninstall" && owned)
	if action == "--installed" {
		if !found || previous == nil {
			return invalid
		}
		return nil
	}
	writePath := func(value string) error {
		if kind == registry.EXPAND_SZ {
			return key.SetExpandStringValue("Path", value)
		}
		return key.SetStringValue("Path", value)
	}
	if action == "--uninstall" {
		if owned && found {
			if err = writePath(next); err != nil {
				return err
			}
			defer broadcast()
		}
		if err = os.Remove(dest); err != nil {
			if owned && found {
				_ = writePath(path)
			}
			return err
		}
		if err = os.Remove(marker); err != nil {
			return err
		}
		_ = os.Remove(dir)
		return nil
	}
	data, err := os.ReadFile(exe)
	if err != nil {
		return err
	}
	if err = replaceFile(dest, data); err != nil {
		return err
	}
	restore := func(name string, content []byte) {
		if content == nil {
			_ = os.Remove(name)
		} else {
			_ = replaceFile(name, content)
		}
	}
	if err = replaceFile(marker, installRecord(data, owned || !found)); err != nil {
		restore(dest, previous)
		return err
	}
	if !found {
		if err = writePath(next); err != nil {
			restore(dest, previous)
			restore(marker, record)
			return err
		}
		broadcast()
	}
	return nil
}

func installRecord(data []byte, owned bool) []byte {
	tag := "existing"
	if owned {
		tag = "added"
	}
	return []byte(fmt.Sprintf("%s\n%x", tag, sha256.Sum256(data)))
}
