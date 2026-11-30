package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

func assetInterceptCandidates(item assetInputItem) (domains, ips, urls []string) {
	add := func(dst *[]string, s string) {
		if s = strings.TrimSpace(s); s != "" {
			*dst = append(*dst, s)
		}
	}

	add(&domains, item.Domain)
	for _, d := range item.BoundDomains {
		add(&domains, d)
	}

	add(&ips, item.IP)
	add(&ips, item.ServiceIP)
	add(&urls, item.URL)

	if item.URL != "" {
		if parsed, err := url.Parse(item.URL); err == nil {
			if host := parsed.Hostname(); host != "" {
				if net.ParseIP(host) != nil {
					add(&ips, host)
				} else {
					add(&domains, host)
				}
			}
		}
	}

	return domains, ips, urls
}

func assetInputLabel(item assetInputItem) string {
	typ := strings.TrimSpace(item.Type)
	var target string

	switch {
	case strings.TrimSpace(item.Domain) != "":
		target = strings.TrimSpace(item.Domain)
	case strings.TrimSpace(item.URL) != "":
		target = strings.TrimSpace(item.URL)
	case strings.TrimSpace(item.IP) != "":
		target = strings.TrimSpace(item.IP)
	case strings.TrimSpace(item.ServiceIP) != "":
		target = strings.TrimSpace(item.ServiceIP)
	default:
		target = "(unknown)"
	}

	if typ != "" {
		return fmt.Sprintf("[%s] %s", typ, target)
	}

	return target
}

// SetAssetStore wires AssetStore and CompanyStore onto ToolSet.
func (t *ToolSet) SetAssetStore(as *db.AssetStore, cs *db.CompanyStore) {
	t.as = as
	t.cs = cs
}

type assetInputItem struct {
	Type string `json:"type"`

	Domain      string   `json:"domain"`
	ICP         string   `json:"icp"`
	RecordType  string   `json:"record_type"`
	RecordValue []string `json:"record_value"`

	IP           string           `json:"ip"`
	BoundDomains []string         `json:"bound_domains"`
	OpenPorts    []db.PortService `json:"open_ports"`

	AppName     string `json:"app_name"`
	BundleID    string `json:"bundle_id"`
	Category    string `json:"category"`
	Description string `json:"description"`
	AppICP      string `json:"app_icp"`
	CompanyID   *int64 `json:"company_id"`

	URL           string           `json:"url"`
	Technologies  []string         `json:"technologies"`
	StatusCode    *int             `json:"status_code"`
	ContentLength *int64           `json:"content_length"`
	PageTitle     string           `json:"page_title"`
	FaviconMMH3   string           `json:"favicon_mmh3"`
	Auth          []map[string]any `json:"auth"`
	ServiceName   string           `json:"service_name"`
	ServiceIP     string           `json:"service_ip"`

	Port  int    `json:"port"`
	Proto string `json:"proto"`

	Method string           `json:"method"`
	Params []map[string]any `json:"params"`
}

func insertAssetsRuleLoadFailure(err error) (tool.Result, bool) {
	if err == nil {
		return tool.Result{}, false
	}

	slog.Warn("[insert_assets] intercept rules unavailable", "err", err)
	return tool.Errorf("asset intercept rules are unavailable; insertion refused"), true
}

func (t *ToolSet) triggerEnrichment(ctx context.Context, typ string, id int64, item assetInputItem) {
	if t.enrich == nil || id <= 0 {
		return
	}

	switch typ {
	case "root_domain", "subdomain":
		if host := strings.TrimSpace(item.Domain); host != "" {
			t.enrich.ResolveDomain(id, host)
		}
	case "service":
		if raw := strings.TrimSpace(item.URL); raw != "" {
			t.enrich.ProbeSite(ctx, id, raw)
		}
	}
}

// insertAssets registers discovered assets in bulk after checking intercept rules.
func (t *ToolSet) insertAssets() tool.CoreTool {
	return writeTool(
		"insert_assets",
		"Register newly discovered assets in bulk; multiple types can be mixed in one call (see the type enum).\n"+
			"Required fields per type: root_domain→domain; ip→ip (must be IPv4/IPv6, not a hostname); subdomain→domain; app→app_name; service(HTTP)→url; service(non-HTTP)→service_name+port (at least one of ip/domain); endpoint→url+method. See each field's own description for the rest.\n"+
			"auth/technologies/params are append-merged, not overwritten.\n"+
			"Returns: {results:[{index,id,type}], errors:[{index,error}]}",
		obj(map[string]any{
			"assets": map[string]any{
				"type":        "array",
				"description": "asset array; each element is one asset record",
				"items": obj(map[string]any{
					"type": map[string]any{
						"type":        "string",
						"enum":        []string{"root_domain", "ip", "subdomain", "app", "service", "endpoint"},
						"description": "asset type",
					},
					"domain":      str("root domain or subdomain (required for root_domain/subdomain)"),
					"icp":         str("ICP registration number (optional)"),
					"record_type": str("DNS record type: A/AAAA/CNAME/MX etc. (optional for subdomain)"),
					"record_value": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "list of DNS record values (optional for subdomain, e.g. [\"1.2.3.4\",\"2.3.4.5\"])",
					},
					"ip": str("IP address — must be an IPv4/IPv6 address, not a hostname (for a hostname use the domain field of type=subdomain); required for ip type; may be filled for service/endpoint types to link the IP"),
					"bound_domains": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "list of domains bound to this IP (optional for ip type)",
					},
					"open_ports": map[string]any{
						"type":        "array",
						"description": "list of open ports (optional for ip type)",
						"items": obj(map[string]any{
							"port":    intp("port number"),
							"service": str("service name, e.g. http/ssh/mysql (optional)"),
						}, "port"),
					},
					"app_name":    str("application name (required for app type)"),
					"bundle_id":   str("Bundle ID (optional for app type)"),
					"category":    str("application category (optional)"),
					"description": str("application description (optional)"),
					"app_icp":     str("application ICP registration (optional)"),
					"company_id":  intp("owning company id (optional for app type; an app cannot be auto-attributed via scope, so specify it explicitly. The id is returned by add_company_scope)"),
					"url":         str("full URL, including scheme and port (required for HTTP service; service_type is auto-set to http)"),
					"status_code": intp("HTTP response status code, e.g. 200/301/403/404 (optional)"),
					"content_length": map[string]any{
						"type":        "integer",
						"description": "HTTP response body size in bytes (optional)",
					},
					"page_title":   str("page <title> content (optional)"),
					"favicon_mmh3": str("favicon MMH3 hash (optional)"),
					"technologies": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "fingerprint/tech-stack list, e.g. [\"Nginx\",\"Vue\",\"Bootstrap\"] (optional)",
					},
					"auth": map[string]any{
						"type":        "array",
						"description": "list of discovered credentials, each with fields like type/username/password (optional, appended not overwritten)",
						"items":       map[string]any{"type": "object"},
					},
					"service_name": str("service name, e.g. ssh/mysql/redis (required for non-HTTP service)"),
					"port":         intp("port number (required for non-HTTP service)"),
					"method":       str("HTTP method: GET/POST/PUT/PATCH/DELETE etc. (required for endpoint)"),
					"params": map[string]any{
						"type":        "array",
						"description": "list of request parameters, each with location(query/body/header/path)/name/value/type (optional, appended not overwritten)",
						"items":       map[string]any{"type": "object"},
					},
				}, "type"),
			},
		}, "assets"),
		func(ctx context.Context, in json.RawMessage) (tool.Result, error) {
			if t.as == nil {
				return tool.Errorf("insert_assets is not enabled: AssetStore is not initialized"), nil
			}

			var args struct {
				Assets []assetInputItem `json:"assets"`
			}

			if err := json.Unmarshal(in, &args); err != nil {
				return tool.Errorf("invalid input: " + err.Error()), nil
			}

			taskID := t.taskID

			type result struct {
				Index int    `json:"index"`
				ID    int64  `json:"id"`
				Type  string `json:"type"`
			}

			type errRow struct {
				Index int    `json:"index"`
				Error string `json:"error"`
			}

			var results []result
			var errs []errRow

			blockRules, err := t.as.ListAssetInterceptRules()
			if out, refused := insertAssetsRuleLoadFailure(err); refused {
				return out, nil
			}

			var allowRules []db.AssetInterceptRule
			if t.taskID > 0 {
				tb, ta, err := t.as.TaskInterceptRulesSplit(t.taskID)
				if out, refused := insertAssetsRuleLoadFailure(err); refused {
					return out, nil
				}

				blockRules = append(blockRules, tb...)
				allowRules = ta
			}

			for i, item := range args.Assets {
				domains, ips, urls := assetInterceptCandidates(item)
				if dec := db.EvaluateAssetGate(blockRules, allowRules, domains, ips, urls); !dec.Allowed {
					errs = append(errs, errRow{
						Index: i,
						Error: fmt.Sprintf("asset %s %s; insertion forbidden", assetInputLabel(item), dec.Reason),
					})
					continue
				}

				typ := strings.TrimSpace(item.Type)
				var id int64
				var err error

				switch typ {
				case "root_domain":
					id, err = t.as.UpsertRootDomain(db.UpsertRootDomainReq{
						Domain: item.Domain,
						ICP:    item.ICP,
						TaskID: taskID,
					})
				case "ip":
					id, err = t.as.UpsertIP(db.UpsertIPReq{
						IP:           item.IP,
						BoundDomains: item.BoundDomains,
						OpenPorts:    item.OpenPorts,
						TaskID:       taskID,
					})
				case "subdomain":
					id, err = t.as.UpsertSubdomain(db.UpsertSubdomainReq{
						Domain:      item.Domain,
						RecordType:  item.RecordType,
						RecordValue: item.RecordValue,
						ICP:         item.ICP,
						TaskID:      taskID,
					})
				case "app":
					id, err = t.as.UpsertApp(db.UpsertAppReq{
						Name:        item.AppName,
						BundleID:    item.BundleID,
						Category:    item.Category,
						Description: item.Description,
						ICP:         item.AppICP,
						CompanyID:   item.CompanyID,
						TaskID:      taskID,
					})
				case "service":
					if item.URL != "" {
						svcIP := item.ServiceIP
						if svcIP == "" {
							svcIP = item.IP
						}

						id, err = t.as.UpsertHTTPService(db.UpsertHTTPServiceReq{
							URL:           item.URL,
							Technologies:  item.Technologies,
							StatusCode:    item.StatusCode,
							ContentLength: item.ContentLength,
							PageTitle:     item.PageTitle,
							FaviconMMH3:   item.FaviconMMH3,
							Auth:          item.Auth,
							IP:            svcIP,
							TaskID:        taskID,
						})
					} else {
						id, err = t.as.UpsertOtherService(db.UpsertOtherServiceReq{
							Domain:      item.Domain,
							IP:          item.IP,
							Port:        item.Port,
							ServiceName: item.ServiceName,
							Auth:        item.Auth,
							TaskID:      taskID,
						})
					}
				case "endpoint":
					id, err = t.as.UpsertEndpoint(db.UpsertEndpointReq{
						URL:    item.URL,
						Method: item.Method,
						Params: item.Params,
						IP:     item.ServiceIP,
						TaskID: taskID,
					})
				default:
					errs = append(errs, errRow{Index: i, Error: "unknown type: " + typ})
					continue
				}

				if err != nil {
					errs = append(errs, errRow{Index: i, Error: err.Error()})
					continue
				}

				results = append(results, result{Index: i, ID: id, Type: typ})
				t.writes.Assets++
				t.anchorOwner(id)
				t.triggerEnrichment(ctx, typ, id, item)

				if taskID > 0 {
					var srcID *int64
					if t.ownerNode > 0 {
						nodeID := t.ownerNode
						srcID = &nodeID
					}

					summary := "registered by the agent via insert_assets"
					if t.ownerNode > 0 {
						summary = fmt.Sprintf("registered via insert_assets by worker intent #%d", t.ownerNode)
					}

					_ = t.as.SetTaskAssetSource(taskID, id, "agent", summary, srcID)
				}

				svcIP := item.ServiceIP
				if svcIP == "" {
					svcIP = item.IP
				}

				_ = t.as.AddAutoScope(taskID, typ, item.Domain, item.URL, svcIP)
			}

			if len(results) > 0 && t.notify != nil {
				t.notify()
			}

			return jsonResult(map[string]any{
				"results": results,
				"errors":  errs,
			})
		},
	)
}

func (t *ToolSet) addCompanyScope() tool.CoreTool {
	return writeTool(
		"add_company_scope",
		"Add domains/IPs/CIDRs/ICP registrations/company keywords to a company's [asset scope] — domains, networks, and ICPs automatically claim matching assets; keywords are only provided to the agent as scope hints.\n"+
			"Company names are unique: if the company doesn't exist it is created; if it exists it is reused (the scope is just merged in).\n"+
			"scope is one entry per line; the system auto-recognizes: root domain / URL / single IP / CIDR range / ICP registration / company keyword.\n"+
			"Always give reason explaining the attribution basis (whois/certificates/ASN etc.).\n"+
			"Guardrails: bare TLDs and overly wide ranges are rejected (IPv4 prefixes must be /16-/32, IPv6 prefixes /32-/128); invalid lines are skipped and reported in errors.",
		obj(map[string]any{
			"company": str("company name (created if absent, reused if present; names are unique)"),
			"scope":   str("asset scope, one entry per line: domain / URL / IP / CIDR / ICP registration / company keyword"),
			"reason":  str("attribution basis (evidence/source); required"),
			"logo":    str("company logo URL (optional; only effective when creating a new company)"),
		}, "company", "scope"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.cs == nil {
				return tool.Errorf("add_company_scope is not enabled: CompanyStore is not initialized"), nil
			}

			var args struct {
				Company string `json:"company"`
				Scope   string `json:"scope"`
				Reason  string `json:"reason"`
				Logo    string `json:"logo"`
			}

			if err := json.Unmarshal(in, &args); err != nil {
				return tool.Errorf(err.Error()), nil
			}

			if strings.TrimSpace(args.Company) == "" {
				return tool.Errorf("company must not be empty"), nil
			}

			cid, _, err := t.cs.UpsertCompany(args.Company, args.Logo)
			if err != nil {
				return tool.Errorf("failed to create/get company: " + err.Error()), nil
			}

			lines := splitLines(args.Scope)
			added, skipped, invalid, errs := t.cs.AddScope(cid, lines, args.Reason)
			out := map[string]any{
				"company_id": cid,
				"added":      added,
				"skipped":    skipped,
				"invalid":    invalid,
			}

			if len(errs) > 0 {
				out["errors"] = errs
			}

			return jsonResult(out)
		},
	)
}

const taskScopeLabel = "coverage scope, not enforced"

func (t *ToolSet) addTaskScope() tool.CoreTool {
	return writeTool(
		"add_task_scope",
		"Add test scope to [this task] — "+taskScopeLabel+": it is the denominator of asset test coverage; nothing blocks a tool call outside it.\n"+
			"Supported kinds: company (all assets under the company) / root_domain (a whole root domain, including all subdomains) / subdomain (a single precise subdomain) / ip / cidr / icp / keyword.\n"+
			"Note: hosts a worker touches one by one are [automatically] added to the scope by the system (precise subdomains), but they count toward coverage and list_untested_assets only under a declared domain or IP root (a root_domain/subdomain/ip/cidr goal target or scope added here or manually; a company/icp/keyword entry is not such a root); this tool is for [deliberate widening] — pulling in a whole root domain / whole company, or adding a specific subdomain/IP.\n"+
			"value: for company pass the company name or id (the company must already exist); for root_domain/subdomain pass a domain; for ip/cidr pass an IP or range; for icp/keyword pass an ICP number or company keyword.\n"+
			"Always give reason explaining the basis (auditable). Use the entries array for multiple entries.",
		obj(map[string]any{
			"entries": map[string]any{"type": "array", "description": "batch: [{kind, value}]. kind ∈ company/root_domain/subdomain/ip/cidr/icp/keyword.", "items": map[string]any{"type": "object"}},
			"kind":    str("[single] company / root_domain / subdomain / ip / cidr / icp / keyword"),
			"value":   str("[single] company name or id / domain / IP / CIDR / ICP / keyword"),
			"reason":  str("basis for adding (for audit); required"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.as == nil {
				return tool.Errorf("add_task_scope is not enabled: AssetStore is not initialized"), nil
			}

			if t.taskID <= 0 {
				return tool.Errorf("add_task_scope requires a task context (no current task)"), nil
			}

			type entry struct {
				Kind  string `json:"kind"`
				Value string `json:"value"`
			}

			var args struct {
				Entries []entry `json:"entries"`
				entry
				Reason string `json:"reason"`
			}

			_ = json.Unmarshal(in, &args)
			items := args.Entries
			if len(items) == 0 {
				items = []entry{args.entry}
			}

			var added []map[string]any
			errs := map[string]string{}

			for i, e := range items {
				row, err := t.as.AddAgentScope(t.taskID, strings.TrimSpace(e.Kind), e.Value, args.Reason, "agent")
				if err != nil {
					errs[strconv.Itoa(i)] = err.Error()
					continue
				}

				added = append(added, map[string]any{
					"kind": row.Kind, "domain": row.Domain, "net": row.Net, "value": row.Value,
					"company_id": row.CompanyID, "source": row.Source, "reason": row.Reason, "expanded": row.Expanded,
				})
			}

			out := map[string]any{"added": added}
			if len(errs) > 0 {
				out["errors"] = errs
			}

			return jsonResult(out)
		},
	)
}

func (t *ToolSet) listUntestedAssets() tool.CoreTool {
	return readTool(
		"list_untested_assets",
		"Query the assets inside the scope of [this task and directly related tasks] that haven't been covered by fact anchors yet (related scopes are read-only; it informs your own judgment about supplementary testing — it doesn't decide for you).\n"+
			"Optional filter by asset type: root_domain/subdomain/service/app/endpoint/ip.\n"+
			"Pagination: page starts at 1, page_size defaults to 10. Returns {assets:[{id,type,label}], total, page, page_size}. Only available in a task context.",
		obj(map[string]any{
			"type":      str("asset type filter (optional): root_domain/subdomain/service/app/endpoint/ip"),
			"page":      intp("page number, starting at 1 (default 1)"),
			"page_size": intp("entries per page (default 10, max 100)"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.as == nil {
				return tool.Errorf("list_untested_assets is not enabled: AssetStore is not initialized"), nil
			}

			if t.taskID <= 0 || t.ts == nil {
				return tool.Errorf("list_untested_assets requires a task context"), nil
			}

			var args struct {
				Type     string `json:"type"`
				Page     int    `json:"page"`
				PageSize int    `json:"page_size"`
			}

			_ = json.Unmarshal(in, &args)
			args.Page = clampToolPage(args.Page)
			args.PageSize = clampToolLimit(args.PageSize, 10)
			offset := (args.Page - 1) * args.PageSize

			assets, total, err := t.as.ListUntestedAssetsWithSources(t.taskID, strings.TrimSpace(args.Type), args.PageSize, offset)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}

			return jsonResult(map[string]any{
				"assets": assets, "total": total, "page": args.Page, "page_size": args.PageSize,
			})
		},
	)
}

func (t *ToolSet) listAssets() tool.CoreTool {
	return readTool(
		"list_assets",
		"Query the asset library: search by DSL expression, or fetch directly by id/ids; supports pagination. Only returns assets inside the test scope of [this task and directly related tasks].\n"+
			"DSL: field=value fuzzy (ILIKE) | field==value exact | field!=value exclusion | numeric fields support > >= < <= | a bare word = full-text fuzzy; combine with AND/OR (AND binds tighter), parentheses for grouping. The asset type uses the separate type parameter, not the DSL.\n"+
			"When neither id nor ids is passed, dsl must be non-empty (no unconditional full-table queries).\n"+
			"Available fields: domain (root/sub/service domain), root_domain, ip, url, page_title, icp, service_name, app_name, method (e.g. GET/POST), service_type (http|other), record_type (e.g. A/CNAME), technology (array, =fuzzy ==exact), port/status_code/company_id (integer).\n"+
			"Examples: status_code>=400 AND technology=shiro ; (port==80 OR port==443) AND technology=nginx",
		obj(map[string]any{
			"dsl":    str(`DSL query expression (syntax/fields in the tool description). Must be non-empty when id/ids are not passed.`),
			"type":   str("asset type filter: root_domain|ip|subdomain|app|service|endpoint (a separate field, stackable with dsl; type alone is not enough for a query — dsl is still required)"),
			"id":     intp("fetch directly by a single asset id (optional, mutually exclusive with dsl/type)"),
			"ids":    map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "fetch directly by multiple asset ids (optional, mutually exclusive with dsl/type)"},
			"limit":  intp("return cap, default 10, max 100 (optional)"),
			"offset": intp("pagination offset, default 0 (optional)"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.as == nil {
				return tool.Errorf("list_assets is not enabled: AssetStore is not initialized"), nil
			}

			var args struct {
				DSL    string  `json:"dsl"`
				Type   string  `json:"type"`
				ID     int64   `json:"id"`
				IDs    []int64 `json:"ids"`
				Limit  int     `json:"limit"`
				Offset int     `json:"offset"`
			}

			_ = json.Unmarshal(in, &args)
			args.Limit = clampToolLimit(args.Limit, 10)
			args.Offset = clampToolOffset(args.Offset)

			var assets []*db.Asset
			var err error

			switch {
			case args.ID > 0:
				assets, err = t.as.GetByIDsInScope(t.taskID, []int64{args.ID})
			case len(args.IDs) > 0:
				assets, err = t.as.GetByIDsInScope(t.taskID, args.IDs)
			case args.DSL != "":
				assets, err = t.as.QueryDSLInScope(args.DSL, args.Type, t.taskID, args.Limit, args.Offset)
			default:
				return tool.Errorf("dsl must not be empty when id/ids are not passed: unconditional queries over all assets are not allowed; please provide query conditions"), nil
			}

			if err != nil {
				return tool.Errorf("DSL error: " + err.Error()), nil
			}

			return jsonResult(map[string]any{
				"count":  len(assets),
				"assets": assets,
			})
		},
	)
}

func (t *ToolSet) listCompanies() tool.CoreTool {
	return readTool(
		"list_companies",
		"List the [companies] in the asset library with their asset scopes (scope) and attributed asset counts. Used to see which companies exist and "+
			"to get a company_id (used when insert_assets links an app, or when list_assets filters by company_id)."+
			"The optional search fuzzy-filters by company name (case-insensitive); empty returns all.",
		obj(map[string]any{
			"search": str("fuzzy filter by company name (optional, case-insensitive); empty returns all"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.cs == nil {
				return tool.Errorf("list_companies is not enabled: CompanyStore is not initialized"), nil
			}

			var args struct {
				Search string `json:"search"`
			}

			_ = json.Unmarshal(in, &args)
			companies, err := t.cs.ListCompanies()
			if err != nil {
				return tool.Errorf("failed to query companies: " + err.Error()), nil
			}

			needle := strings.ToLower(strings.TrimSpace(args.Search))
			type row struct {
				ID         int64    `json:"id"`
				Name       string   `json:"name"`
				AssetCount int      `json:"asset_count"`
				Scope      []string `json:"scope"`
			}

			out := make([]row, 0, len(companies))
			for _, co := range companies {
				if needle != "" && !strings.Contains(strings.ToLower(co.Name), needle) {
					continue
				}

				scope := make([]string, 0, len(co.Scope))
				for _, r := range co.Scope {
					scope = append(scope, r.Raw)
				}

				out = append(out, row{ID: co.ID, Name: co.Name, AssetCount: co.AssetCount, Scope: scope})
			}

			return jsonResult(map[string]any{"count": len(out), "companies": out})
		},
	)
}

func splitLines(s string) []string {
	var out []string
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			out = append(out, line)
		}
	}

	return out
}
