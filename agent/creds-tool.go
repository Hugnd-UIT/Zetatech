package agent

import (
	"context"
	"encoding/json"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

// saveTaskCredential records or updates a target test account for the current task.
func (t *ToolSet) saveTaskCredential() tool.CoreTool {
	return writeTool(
		"save_task_credential",
		"Record (or update) a test account for this task's target. ALWAYS call this immediately after registering an account on the target, with the exact username and password you chose, so the account is not lost. Also use it to update a known account whose password changed. Same (domain, username) is overwritten in place, not duplicated.\n"+
			"Returns: {id, domain, username, source}.",
		obj(map[string]any{
			"domain":   str("domain or host the account belongs to (e.g. target.example.com)"),
			"username": str("login name / email used"),
			"password": str("the exact password that was set — required"),
			"note":     str("optional context, e.g. which registration flow created it"),
		}, "domain", "username", "password"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var args struct {
				Domain   string `json:"domain"`
				Username string `json:"username"`
				Password string `json:"password"`
				Note     string `json:"note"`
			}

			if err := json.Unmarshal(in, &args); err != nil {
				return tool.Errorf("invalid input: " + err.Error()), nil
			}

			if t.ts == nil {
				return tool.Errorf("save_task_credential is not enabled: task store is not initialized"), nil
			}

			id := t.taskID
			if id <= 0 {
				var err error
				id, err = t.ts.TaskID()
				if err != nil || id <= 0 {
					return tool.Errorf("save_task_credential is only available inside a task"), nil
				}

				t.taskID = id
			}

			cred, err := t.ts.UpsertTaskCredential(id, db.TaskCredentialInput{
				Domain:   args.Domain,
				Username: args.Username,
				Password: args.Password,
				Source:   "agent",
				Note:     args.Note,
			})
			if err != nil {
				return tool.Errorf("save_task_credential failed: " + err.Error()), nil
			}

			return jsonResult(map[string]any{
				"id":       cred.ID,
				"domain":   cred.Domain,
				"username": cred.Username,
				"source":   cred.Source,
			})
		},
	)
}

func (t *ToolSet) listTaskCredentials() tool.CoreTool {
	return writeTool(
		"list_task_credentials",
		"List this task's test accounts: user-declared accounts (e.g. program-provided aliases; a user-declared entry with an empty password means: register an account on that domain with a strong password, then record it via save_task_credential) plus accounts recorded by earlier runs. Check this BEFORE registering a new account, and use matching entries for authenticated testing.",
		obj(map[string]any{}),
		func(_ context.Context, _ json.RawMessage) (tool.Result, error) {
			if t.ts == nil {
				return tool.Errorf("list_task_credentials is not enabled: task store is not initialized"), nil
			}

			id := t.taskID
			if id <= 0 {
				var err error
				id, err = t.ts.TaskID()
				if err != nil || id <= 0 {
					return tool.Errorf("list_task_credentials is only available inside a task"), nil
				}

				t.taskID = id
			}

			list, err := t.ts.TaskCredentials(id)
			if err != nil {
				return tool.Errorf("list_task_credentials failed: " + err.Error()), nil
			}

			return jsonResult(map[string]any{"credentials": list})
		},
	)
}

func (t *ToolSet) taskCredentialOverview() []map[string]any {
	if t.ts == nil || t.taskID <= 0 {
		return nil
	}

	list, err := t.ts.TaskCredentials(t.taskID)
	if err != nil || len(list) == 0 {
		return nil
	}

	out := make([]map[string]any, 0, len(list))
	for _, cred := range list {
		row := map[string]any{
			"domain":   cred.Domain,
			"username": cred.Username,
			"source":   cred.Source,
		}

		if cred.Note != "" {
			row["note"] = cred.Note
		}

		if cred.Password == "" {
			row["instruction"] = "no password yet: register an account with this username on this domain (choose a strong unique password), then record it via save_task_credential"
		} else {
			row["password"] = cred.Password
		}

		out = append(out, row)
	}

	return out
}
