package main

import "strings"

// Preserve other entries, including references such as %USERPROFILE%.
func updatePath(path, dir string, remove bool) (string, bool) {
	parts := strings.Split(path, ";")
	for i, part := range parts {
		if strings.EqualFold(strings.TrimRight(strings.Trim(strings.TrimSpace(part), `"`), `\`), dir) {
			if remove {
				return strings.Join(append(parts[:i], parts[i+1:]...), ";"), true
			}
			return path, true
		}
	}
	if remove {
		return path, false
	}
	if path == "" {
		return dir, false
	}
	return path + ";" + dir, false
}
