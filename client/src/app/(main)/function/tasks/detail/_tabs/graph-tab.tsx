"use client";

import * as React from "react";

import { Card, CardContent } from "@/components/ui/card";
import { ExplorationGraph } from "@/components/exploration-graph";
import { api } from "@/lib/api";
import type { Edge, TaskNode } from "@/lib/types";
import { setVisibleInterval } from "@/lib/polling";

export function GraphTab({ taskId }: { taskId: string }) {
  const [nodes, setNodes] = React.useState<TaskNode[]>([]);
  const [edges, setEdges] = React.useState<Edge[]>([]);
  const ref = React.useRef("");

  React.useEffect(() => {
    let cancelled = false;
    ref.current = "";

    const load = () => {
      api
        .explorationGraph(taskId)
        .then((graph) => {
          if (cancelled) return;

          const nextNodes = graph.nodes ?? [];
          const nextEdges = graph.edges ?? [];
          const sig = JSON.stringify([
            nextNodes.map((node) => [node.id, node.type, node.state, node.priority, node.payload]),
            nextEdges.map((edge) => [edge.src, edge.dst, edge.rel]),
          ]);

          if (sig === ref.current) return;

          ref.current = sig;
          setNodes(nextNodes);
          setEdges(nextEdges);
        })
        .catch(() => {});
    };

    load();
    const stop = setVisibleInterval(load, 20000);

    return () => {
      cancelled = true;
      stop();
    };
  }, [taskId]);

  return (
    <Card>
      <CardContent className="p-0">
        <ExplorationGraph nodes={nodes} edges={edges} className="h-[72vh]" />
      </CardContent>
    </Card>
  );
}
