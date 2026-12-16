import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ReactFlow,
  Background,
  ControlButton,
  Controls,
  MiniMap,
  Node,
  Edge,
  NodeProps,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useUpdateNodeInternals,
  Handle,
  Position,
  BackgroundVariant,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { OriginalStructure } from '../types/schema';
import { getTopicInsights, graphNodeId } from '../lib/graphIds';
import '../styles/dashboard.css';
import * as d3Force from 'd3-force';

// Node radii by type (pixels)
const NODE_RADIUS = {
  topic: 24,
  subtopic: 14,
  customInsight: 16,
} as const;

const HANDLE_POINT_COUNT = 24;

// Force configuration (spread-out default vs condensed)
const FORCE_PRESETS = {
  spread: {
    subtopicDistance: 165,
    insightDistance: 145,
    connectionDistance: 245,
    linkStrength: 0.24,
    manyBodyStrength: -420,
    subtopicCharge: -120,
    collidePadding: 18,
    centerStrength: 0.025,
    alphaDecay: 0.055,
  },
  condensed: {
    subtopicDistance: 95,
    insightDistance: 85,
    connectionDistance: 125,
    linkStrength: 0.34,
    manyBodyStrength: -140,
    subtopicCharge: -32,
    collidePadding: 4,
    centerStrength: 0.065,
    alphaDecay: 0.08,
  },
} as const;

interface PhysicsGraphProps {
  structure: OriginalStructure;
  onNodeDetail: (node: GraphNode) => void;
  showSubtopics: boolean;
  showConnections: boolean;
  fitRequest: number;
  focusNodeId: string | null;
  dimUnrelated: boolean;
  physicsPaused: boolean;
  reheatRequest: number;
  nodeScale: number;
  condensed: boolean;
  editMode: boolean;
  onNodeSelect: (node: GraphNode) => void;
  onConnectionSelect: (connectionId: string) => void;
}

export interface GraphNode {
  id: string;
  schemaId?: string;
  type: 'topic' | 'subtopic' | 'customInsight';
  name: string;
  summary: string;
  points?: string[];
  parentTopicId?: string;
  modified?: boolean;
}

interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: 'hierarchical' | 'connection' | 'insight';
  link: string;
  connectionId?: string;
}

// Get radius for a node type
function getNodeRadius(type: string, scale = 1): number {
  const radius = (NODE_RADIUS as Record<string, number>)[type];
  return (radius ?? 16) * scale;
}

function getConnectionHandles(
  source: SimulationNode | undefined,
  target: SimulationNode | undefined,
  fallback: { x: number; y: number }
): { sourceHandle: string; targetHandle: string } {
  const deltaX = (target?.x ?? fallback.x) - (source?.x ?? fallback.x);
  const deltaY = (target?.y ?? fallback.y) - (source?.y ?? fallback.y);
  const angle = Math.atan2(deltaY, deltaX);
  const sourceIndex = Math.round(
    ((angle + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2) * HANDLE_POINT_COUNT
  ) % HANDLE_POINT_COUNT;
  const targetIndex = (sourceIndex + HANDLE_POINT_COUNT / 2) % HANDLE_POINT_COUNT;

  return {
    sourceHandle: `source-${sourceIndex}`,
    targetHandle: `target-${targetIndex}`,
  };
}

// Circle Node Component
function CircleNode({ data, selected, id }: NodeProps<Node>) {
  const nodeType = (data.nodeType as string) || 'topic';
  const radius = getNodeRadius(nodeType, Number(data.nodeScale ?? 1));

  const getStrokeColor = () => {
    switch (nodeType) {
      case 'topic': return 'var(--accent)';
      case 'subtopic': return 'color-mix(in srgb, var(--accent) 58%, var(--bg))';
      case 'customInsight': return 'var(--magenta)';
      default: return 'var(--accent)';
    }
  };
  const getFillColor = () => {
    switch (nodeType) {
      case 'topic': return 'var(--accent)';
      case 'subtopic': return 'color-mix(in srgb, var(--accent) 58%, var(--bg))';
      case 'customInsight': return 'color-mix(in srgb, var(--magenta) 72%, var(--panel))';
      default: return 'var(--accent)';
    }
  };

  return (
    <div
      className={`circle-node circle-node--${nodeType} ${selected ? 'circle-node--selected' : ''}`}
      style={{
        width: radius * 2,
        height: radius * 2,
        borderColor: getStrokeColor(),
      }}
      data-node-id={id}
    >
      <svg width={radius * 2} height={radius * 2} style={{ overflow: 'visible' }}>
        <circle
          cx={radius}
          cy={radius}
          r={radius - 2}
          fill={getFillColor()}
          stroke={getStrokeColor()}
          strokeWidth={nodeType === 'topic' ? 2 : 1.5}
        />
      </svg>
      {Array.from({ length: HANDLE_POINT_COUNT }, (_, index) => {
        const angle = (index / HANDLE_POINT_COUNT) * Math.PI * 2;
        const position = Math.abs(Math.cos(angle)) > Math.abs(Math.sin(angle))
          ? (Math.cos(angle) >= 0 ? Position.Right : Position.Left)
          : (Math.sin(angle) >= 0 ? Position.Bottom : Position.Top);
        const radialOffset = ((radius - 2) / (radius * 2)) * 100;
        const handleStyle = {
          left: `${50 + Math.cos(angle) * radialOffset}%`,
          top: `${50 + Math.sin(angle) * radialOffset}%`,
          right: 'auto',
          bottom: 'auto',
          transform: 'translate(-50%, -50%)',
          width: 2,
          height: 2,
          opacity: 0,
          border: 0,
        };

        return [
          <Handle
            key={`source-${index}`}
            id={`source-${index}`}
            type="source"
            position={position}
            isConnectable={false}
            style={handleStyle}
          />,
          <Handle
            key={`target-${index}`}
            id={`target-${index}`}
            type="target"
            position={position}
            isConnectable={false}
            style={handleStyle}
          />,
        ];
      })}
      <div className="circle-node__tooltip" role="tooltip">
        <strong>{String(data.label ?? '')}</strong>
        {Boolean(data.summary) && <span>{String(data.summary)}</span>}
      </div>
    </div>
  );
}

const nodeTypes = {
  circle: CircleNode,
};

interface SimulationNode extends d3Force.SimulationNodeDatum {
  id: string;
  nodeType: 'topic' | 'subtopic' | 'customInsight';
  name: string;
  summary: string;
  points?: string[];
  parentTopicId?: string;
  modified?: boolean;
}

interface SimulationLink extends d3Force.SimulationLinkDatum<SimulationNode> {
  id: string;
  type: GraphEdge['type'];
  link: string;
  connectionId?: string;
}

function useForceSimulation(
  nodes: GraphNode[],
  edges: GraphEdge[],
  width: number,
  height: number,
  nodeScale: number,
  physicsPaused: boolean,
  condensed: boolean
) {
  const [simulationNodes, setSimulationNodes] = useState<SimulationNode[]>([]);
  const [simulationEdges, setSimulationEdges] = useState<SimulationLink[]>([]);
  const [simulationSettled, setSimulationSettled] = useState(false);
  const simulationRef = useRef<d3Force.Simulation<SimulationNode, undefined> | null>(null);
  const positionsRef = useRef(new Map<string, { x: number; y: number; vx: number; vy: number }>());

  useEffect(() => {
    if (nodes.length === 0) {
      setSimulationNodes([]);
      setSimulationEdges([]);
      setSimulationSettled(true);
      return;
    }

    const forceConfig = condensed ? FORCE_PRESETS.condensed : FORCE_PRESETS.spread;
    setSimulationSettled(false);
    // Seed unpositioned topics across a comfortable initial ring so the graph opens spread out
    const centerX = width / 2;
    const centerY = height / 2;
    const topicNodes = nodes.filter((node) => node.type === 'topic');
    const initialTopicRadius = condensed ? 110 : Math.max(220, Math.min(width, height) * 0.42);
    const topicIndexById = new Map(topicNodes.map((topic, index) => [topic.id, index]));

    const initializedNodes: SimulationNode[] = nodes.map((node) => {
      const previousPosition = positionsRef.current.get(node.id);
      const parentPosition = node.parentTopicId
        ? positionsRef.current.get(node.parentTopicId)
        : undefined;
      let seedPosition: { x: number; y: number } | undefined = previousPosition ?? parentPosition;

      if (!seedPosition && node.type === 'topic') {
        const index = topicIndexById.get(node.id) ?? 0;
        const angle = (index / Math.max(1, topicNodes.length)) * Math.PI * 2 - Math.PI / 2;
        seedPosition = {
          x: centerX + Math.cos(angle) * initialTopicRadius,
          y: centerY + Math.sin(angle) * initialTopicRadius,
        };
      } else if (!seedPosition && node.parentTopicId) {
        const parentIndex = topicIndexById.get(node.parentTopicId) ?? 0;
        const angle = (parentIndex / Math.max(1, topicNodes.length)) * Math.PI * 2 - Math.PI / 2;
        seedPosition = {
          x: centerX + Math.cos(angle) * initialTopicRadius,
          y: centerY + Math.sin(angle) * initialTopicRadius,
        };
      }

      const jitter = condensed ? 24 : 56;
      return {
        ...node,
        nodeType: node.type,
        x: seedPosition
          ? seedPosition.x + (previousPosition ? 0 : (Math.random() - 0.5) * jitter)
          : centerX + (Math.random() - 0.5) * 180,
        y: seedPosition
          ? seedPosition.y + (previousPosition ? 0 : (Math.random() - 0.5) * jitter)
          : centerY + (Math.random() - 0.5) * 180,
        vx: previousPosition?.vx ?? 0,
        vy: previousPosition?.vy ?? 0,
      };
    });

    // Create d3-force simulation
    const simulation = d3Force.forceSimulation<SimulationNode>(initializedNodes)
      .alphaDecay(forceConfig.alphaDecay)
      .force('link', d3Force.forceLink<SimulationNode, SimulationLink>()
        .id((d) => d.id)
        .distance((link) => {
          if (link.type === 'hierarchical') return forceConfig.subtopicDistance;
          if (link.type === 'insight') return forceConfig.insightDistance;
          return forceConfig.connectionDistance;
        })
        .strength((link) => link.type === 'hierarchical' ? 0.9 : forceConfig.linkStrength))
      .force('charge', d3Force.forceManyBody<SimulationNode>()
        .strength((node) => node.nodeType === 'subtopic' ? forceConfig.subtopicCharge : forceConfig.manyBodyStrength))
      .force('collide', d3Force.forceCollide<SimulationNode>()
        .radius((d) => {
          const r = getNodeRadius(d.nodeType, nodeScale);
          return r + forceConfig.collidePadding;
        }))
      .force('center', d3Force.forceCenter(width / 2, height / 2)
        .strength(forceConfig.centerStrength));

    // Set up link force with edges
    // d3-force mutates endpoints into node references, so keep graph data pristine.
    const linkForce = simulation.force('link') as d3Force.ForceLink<SimulationNode, SimulationLink>;
    linkForce.links(edges.map((edge) => ({ ...edge })));

    simulation.on('tick', () => {
      const currentNodes = simulation.nodes();
      positionsRef.current = new Map(currentNodes.map((node) => [
        node.id,
        { x: node.x ?? centerX, y: node.y ?? centerY, vx: node.vx ?? 0, vy: node.vy ?? 0 },
      ]));
      setSimulationNodes([...currentNodes]);
    });
    simulation.on('end', () => setSimulationSettled(true));
    if (physicsPaused) simulation.stop();

    simulationRef.current = simulation;
    setSimulationNodes([...initializedNodes]);
    setSimulationEdges(linkForce.links());

    return () => {
      simulation.stop();
      simulationRef.current = null;
    };
  }, [nodes, edges, width, height, nodeScale, condensed]);

  useEffect(() => {
    const simulation = simulationRef.current;
    if (!simulation) return;
    if (physicsPaused) simulation.stop();
    else simulation.alpha(Math.max(simulation.alpha(), 0.3)).restart();
  }, [physicsPaused]);

  // Expose simulation for manual restarts
  const restartSimulation = useCallback((alpha = 1) => {
    if (simulationRef.current) {
      simulationRef.current.alpha(alpha).restart();
    }
  }, []);

  const moveNode = useCallback((id: string, x: number, y: number, fixed: boolean) => {
    const simulation = simulationRef.current;
    const node = simulation?.nodes().find((item) => item.id === id);
    if (!simulation || !node) return;
    node.x = x;
    node.y = y;
    node.vx = 0;
    node.vy = 0;
    node.fx = fixed ? x : null;
    node.fy = fixed ? y : null;
    positionsRef.current.set(id, { x, y, vx: 0, vy: 0 });
    setSimulationNodes([...simulation.nodes()]);
    if (!physicsPaused) simulation.alpha(fixed ? 0.1 : 0.35).restart();
  }, [physicsPaused]);

  return { simulationNodes, simulationEdges, simulationSettled, restartSimulation, moveNode };
}

function PhysicsGraphContent({
  structure,
  onNodeDetail,
  editMode,
  onNodeSelect,
  onConnectionSelect,
  showSubtopics,
  showConnections,
  fitRequest,
  focusNodeId,
  dimUnrelated,
  physicsPaused,
  reheatRequest,
  nodeScale,
  condensed,
}: PhysicsGraphProps) {
  const { fitView, setCenter } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const updateNodeInternals = useUpdateNodeInternals();
  const containerRef = useRef<HTMLDivElement>(null);
  const hasInitialFitRef = useRef(false);
  const [dimensions, setDimensions] = useState({ width: 800, height: 600 });
  const [edgeTooltip, setEdgeTooltip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [expandedTopics, setExpandedTopics] = useState<Set<string>>(new Set());
  const [collapsedTopics, setCollapsedTopics] = useState<Set<string>>(new Set());
  const pendingClickRef = useRef<{ id: string; timeout: number } | null>(null);
  const showSubtopicsRef = useRef(showSubtopics);
  showSubtopicsRef.current = showSubtopics;
  const DOUBLE_CLICK_DELAY = 300;

  // Build base graph (topics + insights only — no connections here)
  const baseGraph = useMemo(() => {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];

    // Add topic nodes
    structure.topics.forEach((topic) => {
      const id = graphNodeId('topic', topic.id);
      nodes.push({
        id,
        schemaId: topic.id,
        type: 'topic',
        name: topic.name,
        summary: topic.summary,
        modified: topic.modified,
      });
    });

    // Add insight nodes
    structure.topics.forEach((topic) => {
      getTopicInsights(structure, topic).forEach((insight) => {
        const insightId = graphNodeId('customInsight', insight.id);
        const topicId = graphNodeId('topic', topic.id);
        nodes.push({
          id: insightId,
          schemaId: insight.id,
          type: 'customInsight',
          name: insight.name,
          summary: insight.summary,
          parentTopicId: topicId,
          modified: insight.modified ?? true,
        });
        edges.push({
          id: `edge-insight-${insight.id}`,
          source: insightId,
          target: topicId,
          type: 'insight',
          link: 'custom insight for this topic',
        });
      });
    });

    return { nodes, edges };
  }, [structure]);

  // Build subtopic data-ID → position map (used for connection edge resolution)
  const subtopicIdMap = useMemo(() => {
    const map = new Map<string, { topicId: string; topicIndex: number; subIndex: number }>();
    structure.topics.forEach((topic, topicIndex) => {
      topic.subtopics.forEach((sub, subIndex) => {
        map.set(sub.id, { topicId: graphNodeId('topic', topic.id), topicIndex, subIndex });
      });
    });
    return map;
  }, [structure]);

  const topicIdMap = useMemo(() => new Map(
    structure.topics.map((topic) => [topic.id, graphNodeId('topic', topic.id)])
  ), [structure]);
  const insightIdMap = useMemo(() => new Map(
    structure.topics.flatMap((topic) => getTopicInsights(structure, topic))
      .map((insight) => [insight.id, graphNodeId('customInsight', insight.id)])
  ), [structure]);
  const nodeParentTopicMap = useMemo(() => {
    const map = new Map<string, string>();
    structure.topics.forEach((topic) => {
      const topicId = graphNodeId('topic', topic.id);
      topic.subtopics.forEach((sub) => {
        map.set(graphNodeId('subtopic', sub.id), topicId);
      });
      getTopicInsights(structure, topic).forEach((insight) => {
        map.set(graphNodeId('customInsight', insight.id), topicId);
      });
    });
    return map;
  }, [structure]);

  // Build current graph: topics + insights + subtopics + all edge types
  const currentGraph = useMemo(() => {
    const nodes: GraphNode[] = [...baseGraph.nodes];
    const edges: GraphEdge[] = [...baseGraph.edges];

    // Determine which topics should show subtopics
    const topicsWithSubtopics = new Set<string>();
    if (showSubtopics) {
      // The global toggle shows all topic children unless an individual topic is collapsed.
      structure.topics.forEach((topic) => {
        const topicId = graphNodeId('topic', topic.id);
        if (!collapsedTopics.has(topicId)) topicsWithSubtopics.add(topicId);
      });
    } else {
      // Toggle OFF: show subtopics only for individually expanded topics
      expandedTopics.forEach((topicId) => {
        topicsWithSubtopics.add(topicId);
      });
    }

    // Add subtopic nodes + hierarchical edges for visible topics
    topicsWithSubtopics.forEach((topicId) => {
      const topic = structure.topics.find((item) => graphNodeId('topic', item.id) === topicId);
      if (!topic) return;

      topic.subtopics.forEach((sub) => {
        const subId = graphNodeId('subtopic', sub.id);
        nodes.push({
          id: subId,
          schemaId: sub.id,
          type: 'subtopic',
          name: sub.name,
          summary: sub.summary,
          points: sub.points,
          parentTopicId: topicId,
          modified: sub.modified,
        });
        edges.push({
          id: `edge-sub-${topic.id}-${sub.id}`,
          source: topicId,
          target: subId,
          type: 'hierarchical',
          link: 'is a subtopic of',
        });
      });
    });

    // Add cross-topic connection edges (resolving subtopic data IDs → node IDs)
    const collapsedConnectionPairs = new Set<string>();
    const currentNodeTypes = new Map(nodes.map((node) => [node.id, node.type]));
    if (showConnections) structure.connections.forEach((conn, i) => {
      const resolveNodeId = (id: string): string | null => {
        const topicNodeId = topicIdMap.get(id);
        if (topicNodeId) return topicNodeId;
        const insightNodeId = insightIdMap.get(id);
        if (insightNodeId) return insightNodeId;
        const pos = subtopicIdMap.get(id);
        if (!pos) return null;
        const topicId = pos.topicId;
        if (topicsWithSubtopics.has(topicId)) {
          return graphNodeId('subtopic', structure.topics[pos.topicIndex].subtopics[pos.subIndex].id);
        }
        return topicId;
      };

      const sourceId = resolveNodeId(conn.source);
      const targetId = resolveNodeId(conn.target);

      if (sourceId && targetId && sourceId !== targetId) {
        const sourceIsCollapsedTopic = currentNodeTypes.get(sourceId) === 'topic'
          && !topicsWithSubtopics.has(sourceId);
        const targetIsCollapsedTopic = currentNodeTypes.get(targetId) === 'topic'
          && !topicsWithSubtopics.has(targetId);
        const pairKey = [sourceId, targetId].sort().join('|');
        if (!showSubtopics && sourceIsCollapsedTopic && targetIsCollapsedTopic) {
          if (collapsedConnectionPairs.has(pairKey)) return;
          collapsedConnectionPairs.add(pairKey);
        }
        edges.push({
          id: `edge-conn-${i}`,
          source: sourceId,
          target: targetId,
          type: 'connection',
          link: conn.link,
          connectionId: conn.id,
        });
      }
    });

    return { nodes, edges };
  }, [baseGraph, subtopicIdMap, topicIdMap, insightIdMap, showSubtopics, expandedTopics, collapsedTopics, showConnections, structure]);

  // Initialize force simulation
  const { simulationNodes, simulationEdges, simulationSettled, restartSimulation: restartForceSimulation, moveNode } = useForceSimulation(
    currentGraph.nodes,
    currentGraph.edges,
    dimensions.width,
    dimensions.height,
    nodeScale,
    physicsPaused,
    condensed
  );

  // Update dimensions on resize
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const updateDimensions = () => {
      const { width, height } = container.getBoundingClientRect();
      setDimensions({ width, height });
    };

    updateDimensions();
    const observer = new ResizeObserver(updateDimensions);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Convert simulation state to React Flow nodes/edges
  const { flowNodes, flowEdges } = useMemo(() => {
    const simulationNodeById = new Map(simulationNodes.map((node) => [node.id, node]));
    const nodes: Node[] = simulationNodes.map((node) => {
      const radius = getNodeRadius(node.nodeType, nodeScale);
      return {
        id: node.id,
        type: 'circle',
        width: radius * 2,
        height: radius * 2,
        position: {
          x: (node.x ?? dimensions.width / 2) - radius,
          y: (node.y ?? dimensions.height / 2) - radius,
        },
        data: {
          nodeType: node.nodeType,
          label: node.name,
          summary: node.summary,
          modified: node.modified,
          nodeScale,
        },
      };
    });

    const edges: Edge[] = simulationEdges.map((edge) => {
      const sourceId = typeof edge.source === 'object' ? edge.source.id : String(edge.source);
      const targetId = typeof edge.target === 'object' ? edge.target.id : String(edge.target);
      const edgeType = edge.type;
      const { sourceHandle, targetHandle } = getConnectionHandles(
        simulationNodeById.get(sourceId),
        simulationNodeById.get(targetId),
        { x: dimensions.width / 2, y: dimensions.height / 2 }
      );
      const isConnectedToFocus = !focusNodeId
        || sourceId === focusNodeId
        || targetId === focusNodeId;

      return {
        id: edge.id,
        source: sourceId,
        target: targetId,
        sourceHandle,
        targetHandle,
        type: edgeType === 'hierarchical' ? 'straight' : 'default',
        animated: edgeType !== 'hierarchical',
        data: { link: edge.link, connectionId: edge.connectionId },
        style: {
          stroke: edgeType === 'insight' ? 'var(--magenta)' :
                  edgeType === 'connection' ? 'var(--accent)' :
                  'var(--accent)',
          strokeWidth: edgeType === 'hierarchical' ? 2 : 1.5,
          opacity: !dimUnrelated || isConnectedToFocus
            ? edgeType === 'hierarchical' ? 0.78 : 0.9
            : 0.12,
          strokeDasharray: edgeType === 'insight' ? '4 3' :
                           edgeType === 'connection' ? '8 4' :
                           undefined,
        },
      };
    });

    return { flowNodes: nodes, flowEdges: edges };
  }, [simulationNodes, simulationEdges, dimensions, nodeScale, focusNodeId, dimUnrelated]);

  const focusedNodeIds = useMemo(() => {
    if (!focusNodeId) return null;
    const connected = new Set([focusNodeId]);
    simulationEdges.forEach((edge) => {
      const sourceId = typeof edge.source === 'object' ? edge.source.id : String(edge.source);
      const targetId = typeof edge.target === 'object' ? edge.target.id : String(edge.target);
      if (sourceId === focusNodeId) connected.add(targetId);
      if (targetId === focusNodeId) connected.add(sourceId);
    });
    return connected;
  }, [focusNodeId, simulationEdges]);

  const visibleFlowNodes = useMemo(() => {
    if (!dimUnrelated || !focusedNodeIds) return flowNodes;
    return flowNodes.map((node) => ({
      ...node,
      style: {
        ...node.style,
        opacity: focusedNodeIds.has(node.id) ? 1 : 0.18,
      },
    }));
  }, [dimUnrelated, flowNodes, focusedNodeIds]);

  const restartSimulation = useCallback((alpha = 1) => {
    if (!physicsPaused) restartForceSimulation(alpha);
  }, [physicsPaused, restartForceSimulation]);

  const flowNodeIds = flowNodes.map((node) => node.id).join('|');

  useEffect(() => {
    if (!flowNodeIds) return;

    const frame = window.requestAnimationFrame(() => {
      updateNodeInternals(flowNodeIds.split('|'));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [flowNodeIds, nodeScale, updateNodeInternals]);

  const graphBounds = useMemo(() => {
    if (simulationNodes.length === 0) return null;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const node of simulationNodes) {
      const r = getNodeRadius(node.nodeType, nodeScale);
      const x = node.x ?? dimensions.width / 2;
      const y = node.y ?? dimensions.height / 2;
      minX = Math.min(minX, x - r);
      minY = Math.min(minY, y - r);
      maxX = Math.max(maxX, x + r);
      maxY = Math.max(maxY, y + r);
    }

    const spanX = Math.max(200, maxX - minX);
    const spanY = Math.max(200, maxY - minY);
    const fitZoom = Math.min(
      (dimensions.width * 0.78) / spanX,
      (dimensions.height * 0.78) / spanY
    );
    const maxZoomOut = Math.max(0.1, Math.min(0.3, fitZoom * 0.9));

    return {
      centerX: (minX + maxX) / 2,
      centerY: (minY + maxY) / 2,
      maxZoomOut,
    };
  }, [dimensions.height, dimensions.width, nodeScale, simulationNodes]);

  const effectiveMinZoom = graphBounds?.maxZoomOut ?? 0.3;

  useEffect(() => {
    hasInitialFitRef.current = false;
  }, [condensed, structure]);

  useEffect(() => {
    if (!nodesInitialized || !graphBounds || hasInitialFitRef.current) return;

    const frame = window.requestAnimationFrame(() => {
      void setCenter(graphBounds.centerX, graphBounds.centerY, {
        zoom: graphBounds.maxZoomOut,
        duration: simulationSettled ? 250 : 0,
      });
      if (simulationSettled) hasInitialFitRef.current = true;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [graphBounds, nodesInitialized, setCenter, simulationSettled]);

  useEffect(() => {
    if (fitRequest > 0 && graphBounds) {
      void setCenter(graphBounds.centerX, graphBounds.centerY, {
        zoom: graphBounds.maxZoomOut,
        duration: 300,
      });
    } else if (fitRequest > 0) {
      void fitView({ padding: 0.25, minZoom: effectiveMinZoom, duration: 300 });
    }
  }, [effectiveMinZoom, fitRequest, fitView, graphBounds, setCenter]);

  useEffect(() => {
    if (focusNodeId && flowNodeIds.split('|').includes(focusNodeId)) {
      void fitView({ nodes: [{ id: focusNodeId }], padding: 0.6, duration: 450 });
    }
  }, [fitView, focusNodeId, flowNodeIds]);

  useEffect(() => {
    if (!focusNodeId) return;
    const topicId = nodeParentTopicMap.get(focusNodeId);
    if (!topicId) return;
    setCollapsedTopics((previous) => {
      if (!previous.has(topicId)) return previous;
      const next = new Set(previous);
      next.delete(topicId);
      return next;
    });
    setExpandedTopics((previous) => (previous.has(topicId) ? previous : new Set(previous).add(topicId)));
  }, [focusNodeId, nodeParentTopicMap]);

  useEffect(() => {
    if (reheatRequest > 0) restartSimulation(1);
  }, [reheatRequest, restartSimulation]);

  const toggleTopicSubtopics = useCallback((nodeId: string) => {
    if (!nodeId.startsWith('topic:')) return;
    if (showSubtopicsRef.current) {
      setCollapsedTopics((prev) => {
        const next = new Set(prev);
        if (next.has(nodeId)) next.delete(nodeId);
        else next.add(nodeId);
        return next;
      });
      return;
    }

    setExpandedTopics((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  useEffect(() => () => {
    if (pendingClickRef.current) {
      window.clearTimeout(pendingClickRef.current.timeout);
    }
  }, []);

  // Delay single-click expansion so a double-click can cancel it.
  const handleNodeClick = useCallback((_: React.MouseEvent, node: Node) => {
    const graphNode = currentGraph.nodes.find((item) => item.id === node.id);
    if (editMode) {
      if (graphNode) onNodeSelect(graphNode);
      return;
    }

    const pendingClick = pendingClickRef.current;
    if (pendingClick?.id === node.id) {
      window.clearTimeout(pendingClick.timeout);
      pendingClickRef.current = null;

      if (graphNode) {
        onNodeDetail(graphNode);
        restartSimulation(0.3);
      }
      return;
    }

    if (pendingClick) {
      window.clearTimeout(pendingClick.timeout);
      toggleTopicSubtopics(pendingClick.id);
    }

    const timeout = window.setTimeout(() => {
      pendingClickRef.current = null;
      toggleTopicSubtopics(node.id);
    }, DOUBLE_CLICK_DELAY);
    pendingClickRef.current = { id: node.id, timeout };
  }, [currentGraph.nodes, editMode, onNodeDetail, onNodeSelect, restartSimulation, toggleTopicSubtopics]);

  const handleEdgeClick = useCallback((_: React.MouseEvent, edge: Edge) => {
    const connectionId = edge.data?.connectionId;
    if (editMode && typeof connectionId === 'string') onConnectionSelect(connectionId);
  }, [editMode, onConnectionSelect]);

  const handleNodeDrag = useCallback((_: MouseEvent | TouchEvent, node: Node) => {
    const simulationNode = simulationNodes.find((item) => item.id === node.id);
    if (!simulationNode) return;
    const radius = getNodeRadius(simulationNode.nodeType, nodeScale);
    moveNode(node.id, node.position.x + radius, node.position.y + radius, true);
  }, [moveNode, nodeScale, simulationNodes]);

  const handleNodeDragStop = useCallback((_: MouseEvent | TouchEvent, node: Node) => {
    const simulationNode = simulationNodes.find((item) => item.id === node.id);
    if (!simulationNode) return;
    const radius = getNodeRadius(simulationNode.nodeType, nodeScale);
    moveNode(node.id, node.position.x + radius, node.position.y + radius, false);
  }, [moveNode, nodeScale, simulationNodes]);

  const handleEdgeMouseEnter = useCallback((event: React.MouseEvent, edge: Edge) => {
    const bounds = containerRef.current?.getBoundingClientRect();
    const text = edge.data?.link;
    if (!bounds || typeof text !== 'string' || !text) return;

    setEdgeTooltip({
      text,
      x: Math.min(event.clientX - bounds.left + 12, bounds.width - 280),
      y: Math.min(event.clientY - bounds.top + 12, bounds.height - 70),
    });
  }, []);

  const handleMaxZoomOutAndCenter = useCallback(() => {
    if (graphBounds) {
      void setCenter(graphBounds.centerX, graphBounds.centerY, {
        zoom: graphBounds.maxZoomOut,
        duration: 280,
      });
    } else {
      void fitView({ padding: 0.25, minZoom: effectiveMinZoom, duration: 280 });
    }
  }, [effectiveMinZoom, fitView, graphBounds, setCenter]);

  return (
    <div className="dashboard-flow" ref={containerRef}>
      {edgeTooltip && (
        <div
          className="graph-edge-tooltip"
          style={{ left: Math.max(8, edgeTooltip.x), top: Math.max(8, edgeTooltip.y) }}
          role="tooltip"
        >
          {edgeTooltip.text}
        </div>
      )}
      <ReactFlow
        nodes={visibleFlowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        onNodeClick={handleNodeClick}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onEdgeClick={handleEdgeClick}
        onEdgeMouseEnter={handleEdgeMouseEnter}
        onEdgeMouseLeave={() => setEdgeTooltip(null)}
        nodesDraggable={editMode}
        minZoom={effectiveMinZoom}
        maxZoom={2}
        className="dashboard-flow__graph"
      >
        <Background color="var(--border-soft)" variant={BackgroundVariant.Dots} gap={40} size={1} />
        <Controls className="dashboard-flow__controls">
          <ControlButton
            onClick={handleMaxZoomOutAndCenter}
            title="Max zoom out & center"
            aria-label="Max zoom out and center graph"
          >
            <svg
              viewBox="0 0 16 16"
              className="controls-stroke-icon"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="2.2" />
              <path d="M5.5 5.5 2.5 2.5M2.5 2.5v2.6M2.5 2.5h2.6" />
              <path d="M10.5 5.5 13.5 2.5M13.5 2.5v2.6M13.5 2.5h-2.6" />
              <path d="M5.5 10.5 2.5 13.5M2.5 13.5v-2.6M2.5 13.5h2.6" />
              <path d="M10.5 10.5 13.5 13.5M13.5 13.5v-2.6M13.5 13.5h-2.6" />
            </svg>
          </ControlButton>
        </Controls>
        <MiniMap
          className="dashboard-flow__minimap"
          nodeColor={(node) => {
            const nodeType = node.data?.nodeType;
            if (nodeType === 'topic') return 'var(--accent)';
            if (nodeType === 'customInsight') return 'var(--magenta)';
            return 'var(--muted)';
          }}
        />

      </ReactFlow>
    </div>
  );
}

export default function PhysicsGraph(props: PhysicsGraphProps) {
  return (
    <ReactFlowProvider>
      <PhysicsGraphContent {...props} />
    </ReactFlowProvider>
  );
}