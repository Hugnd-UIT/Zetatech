package chat

import (
	"errors"
	"fmt"

	"github.com/Hugnd-UIT/Zetatech/notify"
)

// MaskConfig returns a copy of cfg with transport secret fields masked.
func MaskConfig(kind string, cfg map[string]any) map[string]any {
	t, ok := Get(kind)
	if !ok {
		return map[string]any{}
	}
	secrets := map[string]bool{}
	for _, k := range t.SecretKeys() {
		secrets[k] = true
	}
	out := make(map[string]any, len(cfg))
	for k, v := range cfg {
		if !secrets[k] {
			out[k] = v
			continue
		}
		if s, ok := v.(string); ok && s != "" {
			out[k] = notify.MaskedValue(s)
		}
	}
	return out
}

// PrepareConfigUpdate merges incoming config into stored, requiring fresh secrets if destination changed.
func PrepareConfigUpdate(kind string, stored, incoming map[string]any) (map[string]any, error) {
	t, ok := Get(kind)
	if !ok {
		return nil, fmt.Errorf("chat bridge kind %q is not registered", kind)
	}
	if stored == nil {
		stored = map[string]any{}
	}
	changed := false
	for _, k := range t.DestinationKeys() {
		in, present := incoming[k]
		if !present {
			continue
		}
		if fmt.Sprint(in) != fmt.Sprint(stored[k]) && !(in == "" && stored[k] == nil) {
			changed = true
		}
	}
	if changed {
		for _, k := range t.SecretKeys() {
			s, _ := incoming[k].(string)
			if s == "" || notify.IsMasked(s) {
				return nil, errors.New("the API address changed: enter the bot token again")
			}
		}
	}
	return notify.MergeConfig(stored, incoming), nil
}
