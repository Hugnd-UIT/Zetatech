package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"

	"github.com/Hugnd-UIT/Zetatech/db"
)

type cgNode struct {
	ID    int64
	Kind  string
	State string
}

type cgEdge struct {
	From int64
	Rel  string
	To   int64
}

type coldParams struct {
	R int
	K int
}

func defaultColdParams() coldParams { return coldParams{R: 6, K: 2} }

// coldGraph holds an in-memory exploration adjacency view excluding digest covers edges.
type coldGraph struct {
	nodes    map[int64]cgNode
	children map[int64][]int64
	parents  map[int64][]int64
}

func newColdGraph(nodes []cgNode, edges []cgEdge) *coldGraph {
	graph := &coldGraph{
		nodes:    make(map[int64]cgNode, len(nodes)),
		children: map[int64][]int64{},
		parents:  map[int64][]int64{},
	}
	for _, node := range nodes {
		graph.nodes[node.ID] = node
	}
	for _, edge := range edges {
		if edge.Rel == db.RelCovers {
			continue
		}
		if _, ok := graph.nodes[edge.From]; !ok {
			continue
		}
		if _, ok := graph.nodes[edge.To]; !ok {
			continue
		}
		graph.children[edge.From] = append(graph.children[edge.From], edge.To)
		graph.parents[edge.To] = append(graph.parents[edge.To], edge.From)
	}
	return graph
}

func liveIntent(node cgNode) bool {
	if node.Kind != db.KindIntent {
		return false
	}
	switch node.State {
	case "open", "running", "paused":
		return true
	}
	return false
}

func foldable(kind string) bool { return kind == db.KindIntent || kind == db.KindFact }

// hotSet marks live intents, their ancestors, and their direct children as hot.
func (g *coldGraph) hotSet() map[int64]bool {
	hot := map[int64]bool{}
	var stack []int64
	for _, node := range g.nodes {
		if liveIntent(node) {
			stack = append(stack, node.ID)
		}
	}

	for len(stack) > 0 {
		id := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if hot[id] {
			continue
		}
		hot[id] = true
		stack = append(stack, g.parents[id]...)
	}

	for _, node := range g.nodes {
		if liveIntent(node) {
			for _, child := range g.children[node.ID] {
				hot[child] = true
			}
		}
	}
	return hot
}

func (g *coldGraph) structuralCold(hot map[int64]bool) map[int64]bool {
	cold := map[int64]bool{}
	for id, node := range g.nodes {
		if foldable(node.Kind) && !hot[id] {
			cold[id] = true
		}
	}
	return cold
}

type stampOp struct {
	ID    int64
	Set   bool
	Round int64
}

// computeStampOps stamps newly cold nodes and clears stamps on revived nodes.
func computeStampOps(cold map[int64]bool, since map[int64]*int64, round int64) []stampOp {
	var ops []stampOp
	seen := map[int64]bool{}
	for id := range cold {
		seen[id] = true
		if since[id] == nil {
			ops = append(ops, stampOp{ID: id, Set: true, Round: round})
		}
	}
	for id, stamp := range since {
		if stamp != nil && !seen[id] {
			ops = append(ops, stampOp{ID: id, Set: false})
		}
	}
	sort.Slice(ops, func(i, j int) bool { return ops[i].ID < ops[j].ID })
	return ops
}

func (g *coldGraph) eligibleCold(cold map[int64]bool, since map[int64]*int64, round int64, params coldParams) map[int64]bool {
	out := map[int64]bool{}
	for id := range cold {
		if stamp := since[id]; stamp != nil && round-*stamp >= int64(params.R) {
			out[id] = true
		}
	}
	return out
}

type block struct {
	Members []int64
	Anchors []int64
}

// group partitions cold nodes into connected blocks and rescues shared-parent singletons.
func (g *coldGraph) group(set map[int64]bool, params coldParams) []block {
	uf := newUnionFind(set)
	for from := range set {
		for _, to := range g.children[from] {
			if set[to] {
				uf.union(from, to)
			}
		}
	}

	grouped := map[int64][]int64{}
	for _, ids := range uf.components() {
		if len(ids) != 1 {
			continue
		}
		id := ids[0]
		for _, parent := range g.parents[id] {
			if g.nodes[parent].Kind == db.KindDigest {
				continue
			}
			grouped[parent] = append(grouped[parent], id)
		}
	}
	for _, siblings := range grouped {
		if len(siblings) < 2 {
			continue
		}
		for i := 1; i < len(siblings); i++ {
			uf.union(siblings[0], siblings[i])
		}
	}

	var blocks []block
	for _, ids := range uf.components() {
		if len(ids) < params.K {
			continue
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		members := make(map[int64]bool, len(ids))
		for _, id := range ids {
			members[id] = true
		}
		seen := map[int64]bool{}
		for _, id := range ids {
			for _, parent := range g.parents[id] {
				if members[parent] {
					continue
				}
				node, ok := g.nodes[parent]
				if !ok || node.Kind == db.KindDigest {
					continue
				}
				seen[parent] = true
			}
		}
		anchors := make([]int64, 0, len(seen))
		for id := range seen {
			anchors = append(anchors, id)
		}
		sort.Slice(anchors, func(i, j int) bool { return anchors[i] < anchors[j] })
		blocks = append(blocks, block{Members: ids, Anchors: anchors})
	}
	sort.Slice(blocks, func(i, j int) bool { return blocks[i].Members[0] < blocks[j].Members[0] })
	return blocks
}

func blockSignature(item block, versions map[int64]int) string {
	hash := sha256.New()
	for _, id := range item.Members {
		fmt.Fprintf(hash, "m:%d:%d;", id, versions[id])
	}
	for _, id := range item.Anchors {
		fmt.Fprintf(hash, "a:%d:%d;", id, versions[id])
	}
	return hex.EncodeToString(hash.Sum(nil))
}

type unionFind struct{ parent map[int64]int64 }

func newUnionFind(set map[int64]bool) *unionFind {
	uf := &unionFind{parent: make(map[int64]int64, len(set))}
	for id := range set {
		uf.parent[id] = id
	}
	return uf
}

func (u *unionFind) find(x int64) int64 {
	for u.parent[x] != x {
		u.parent[x] = u.parent[u.parent[x]]
		x = u.parent[x]
	}
	return x
}

func (u *unionFind) union(a, b int64) {
	ra, rb := u.find(a), u.find(b)
	if ra != rb {
		u.parent[ra] = rb
	}
}

func (u *unionFind) components() map[int64][]int64 {
	out := map[int64][]int64{}
	for id := range u.parent {
		root := u.find(id)
		out[root] = append(out[root], id)
	}
	return out
}
