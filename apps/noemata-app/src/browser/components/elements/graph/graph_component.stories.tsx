import { preview } from '@noemata/stories/.storybook/preview.ts';
import type {
  GraphNode,
  GraphEdge,
} from '@noemata/frames/shared/blocks/nodes/blocks/graph/graph_element.ts';
import { HeightMatrix } from '../testing/height_frame.tsx';
import { GraphComponent } from './graph_component.tsx';

type Color = 'default' | 'info' | 'success' | 'warning' | 'error' | 'muted';

function gn(title: string, color?: Color, iconType?: string): GraphNode {
  return { title, color, iconType };
}

function ge(from: string, to: string, color?: Color): GraphEdge {
  return { from, to, color };
}

function serviceMapData() {
  const nodes = new Map<string, GraphNode>([
    ['gateway', gn('API Gateway', 'info')],
    ['auth', gn('Auth Service', 'success')],
    ['users', gn('User Service', 'info')],
    ['orders', gn('Order Service', 'warning')],
    ['payments', gn('Payment Service', 'error')],
    ['inventory', gn('Inventory', 'success')],
    ['notifications', gn('Notifications', 'muted')],
    ['db', gn('PostgreSQL', 'default')],
    ['cache', gn('Redis Cache', 'warning')],
  ]);

  const edges: GraphEdge[] = [
    ge('gateway', 'auth'),
    ge('gateway', 'users'),
    ge('gateway', 'orders'),
    ge('auth', 'cache'),
    ge('users', 'db'),
    ge('orders', 'payments'),
    ge('orders', 'inventory'),
    ge('orders', 'notifications'),
    ge('payments', 'db'),
    ge('inventory', 'db'),
    ge('users', 'cache'),
  ];

  return { nodes, edges };
}

function treeData() {
  const nodes = new Map<string, GraphNode>([
    ['app', gn('my-app', 'info')],
    ['react', gn('react', 'success')],
    ['react-dom', gn('react-dom', 'success')],
    ['scheduler', gn('scheduler', 'muted')],
    ['lodash', gn('lodash', 'warning')],
    ['webpack', gn('webpack', 'error')],
    ['babel', gn('babel', 'default')],
    ['core-js', gn('core-js', 'muted')],
    ['terser', gn('terser', 'muted')],
    ['tslib', gn('tslib', 'info')],
  ]);

  const edges: GraphEdge[] = [
    ge('app', 'react'),
    ge('app', 'react-dom'),
    ge('app', 'lodash'),
    ge('app', 'webpack'),
    ge('react-dom', 'react'),
    ge('react-dom', 'scheduler'),
    ge('webpack', 'babel'),
    ge('webpack', 'terser'),
    ge('babel', 'core-js'),
    ge('react', 'tslib'),
  ];

  return { nodes, edges };
}

function forceData() {
  const nodes = new Map<string, GraphNode>([
    ['a', gn('Node A', 'info')],
    ['b', gn('Node B', 'success')],
    ['c', gn('Node C', 'warning')],
    ['d', gn('Node D', 'error')],
    ['e', gn('Node E', 'default')],
    ['f', gn('Node F', 'info')],
    ['g', gn('Node G', 'success')],
    ['h', gn('Node H', 'muted')],
    ['i', gn('Node I', 'warning')],
    ['j', gn('Node J', 'error')],
    ['k', gn('Node K', 'default')],
    ['l', gn('Node L', 'info')],
  ]);

  const edges: GraphEdge[] = [
    ge('a', 'b'),
    ge('a', 'c'),
    ge('b', 'd'),
    ge('c', 'd'),
    ge('d', 'e'),
    ge('e', 'a'), // cycle
    ge('f', 'g'),
    ge('g', 'h'),
    ge('h', 'f'), // cycle
    ge('i', 'j'),
    ge('j', 'k'),
    ge('k', 'l'),
    ge('l', 'i'), // cycle
    ge('a', 'f'),
    ge('d', 'i'),
  ];

  return { nodes, edges };
}

function generateLargeGraph(count: number) {
  const colors: Color[] = ['info', 'success', 'warning', 'error', 'default', 'muted'];
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];

  for (let i = 0; i < count; i++) {
    nodes.set(`n${i}`, gn(`Service ${i}`, colors[i % colors.length]));
  }

  for (let i = 1; i < count; i++) {
    const parentIdx = Math.floor((i - 1) / 3);
    edges.push(ge(`n${parentIdx}`, `n${i}`));
  }

  for (let i = 10; i < count; i += 7) {
    const target = Math.floor(Math.random() * Math.min(i, count));
    if (target !== i) {
      edges.push(ge(`n${i}`, `n${target}`, colors[i % colors.length]));
    }
  }

  return { nodes, edges };
}

function renderGraph(props: React.ComponentProps<typeof GraphComponent>) {
  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <GraphComponent {...props} />
    </div>
  );
}

const meta = preview.meta({
  title: '@element/graph',
  component: GraphComponent,
  parameters: { layout: 'fullscreen' },
});

export const ServiceMap = meta.story({
  name: 'Service map (layered, chip)',
  render() {
    const { nodes, edges } = serviceMapData();
    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'layered', direction: 'RIGHT' },
    });
  },
});

export const ServiceMapCircle = meta.story({
  name: 'Service map (layered, circle)',
  render() {
    const { nodes, edges } = serviceMapData();
    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'layered', direction: 'RIGHT', nodeStyle: 'circle' },
    });
  },
});

export const FixedAndAutoHeight = meta.story({
  name: 'Fixed vs auto height',
  render() {
    const { nodes, edges } = serviceMapData();
    return (
      <div style={{ padding: 24 }}>
        <HeightMatrix
          render={() => (
            <GraphComponent
              nodes={nodes}
              edges={edges}
              layout={{ algorithm: 'layered', direction: 'DOWN' }}
            />
          )}
        />
      </div>
    );
  },
});

export const DependencyTree = meta.story({
  name: 'Dependency tree (mrtree)',
  render() {
    const { nodes, edges } = treeData();
    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'tree', direction: 'DOWN' },
    });
  },
});

export const ForceLayout = meta.story({
  name: 'Force layout',
  render() {
    const { nodes, edges } = forceData();
    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'force' },
    });
  },
});

export const EmptyState = meta.story({
  name: 'Empty state',
  render() {
    return renderGraph({ nodes: new Map(), edges: [] });
  },
});

export const NodeClick = meta.story({
  name: 'Node click',
  render() {
    const { nodes, edges } = serviceMapData();
    const clickable = new Map([...nodes].map(([id, node]) => [id, { ...node, clickable: true }]));
    return renderGraph({
      nodes: clickable,
      edges,
      nodeAriaHasPopup: 'dialog',
      onNodeClick: (nodeId: string) => {
        // eslint-disable-next-line no-console
        console.log('onNodeClick', nodeId);
      },
    });
  },
});

export const WeightedEdges = meta.story({
  name: 'Weighted edges',
  render() {
    const { nodes, edges } = serviceMapData();
    const weighted = edges.map((edge, i) => ({
      ...edge,
      weight: [14227, 8392, 1787, 662, 130, 12][i % 6],
    }));
    return renderGraph({ nodes, edges: weighted, layout: { direction: 'RIGHT' } });
  },
});

export const LargeGraph = meta.story({
  name: 'Large graph (50 nodes)',
  render() {
    const { nodes, edges } = generateLargeGraph(50);
    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'layered' },
    });
  },
});

export const ServiceMapWithIcons = meta.story({
  name: 'Service map (with icons)',
  render() {
    const nodes = new Map<string, GraphNode>([
      ['gateway', gn('API Gateway', 'info', 'globe')],
      ['auth', gn('Auth Service', 'success', 'shield')],
      ['users', gn('User Service', 'info', 'users')],
      ['orders', gn('Order Service', 'warning', 'shopping-cart')],
      ['payments', gn('Payment Service', 'error', 'credit-card')],
      ['inventory', gn('Inventory', 'success', 'package')],
      ['notifications', gn('Notifications', 'muted', 'bell')],
      ['db', gn('PostgreSQL', 'default', 'database')],
      ['cache', gn('Redis Cache', 'warning', 'memory-stick')],
    ]);

    const edges: GraphEdge[] = [
      ge('gateway', 'auth'),
      ge('gateway', 'users'),
      ge('gateway', 'orders'),
      ge('auth', 'cache'),
      ge('users', 'db'),
      ge('orders', 'payments'),
      ge('orders', 'inventory'),
      ge('orders', 'notifications'),
      ge('payments', 'db'),
      ge('inventory', 'db'),
      ge('users', 'cache'),
    ];

    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'layered', direction: 'RIGHT' },
    });
  },
});

export const DependencyTreeWithIcons = meta.story({
  name: 'Dependency tree (with icons)',
  render() {
    const nodes = new Map<string, GraphNode>([
      ['app', gn('my-app', 'info', 'app-window')],
      ['react', gn('react', 'success', 'atom')],
      ['react-dom', gn('react-dom', 'success', 'box')],
      ['scheduler', gn('scheduler', 'muted', 'calendar-clock')],
      ['lodash', gn('lodash', 'warning', 'wrench')],
      ['webpack', gn('webpack', 'error', 'code')],
      ['babel', gn('babel', 'default', 'circuit-board')],
      ['core-js', gn('core-js', 'muted', 'library')],
      ['terser', gn('terser', 'muted', 'scissors')],
      ['tslib', gn('tslib', 'info', 'library')],
    ]);

    const edges: GraphEdge[] = [
      ge('app', 'react'),
      ge('app', 'react-dom'),
      ge('app', 'lodash'),
      ge('app', 'webpack'),
      ge('react-dom', 'react'),
      ge('react-dom', 'scheduler'),
      ge('webpack', 'babel'),
      ge('webpack', 'terser'),
      ge('babel', 'core-js'),
      ge('react', 'tslib'),
    ];

    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'tree', direction: 'DOWN' },
    });
  },
});

export const Tooltips = meta.story({
  name: 'Tooltips',
  render() {
    const nodes = new Map<string, GraphNode>([
      [
        'gateway',
        {
          title: 'API Gateway',
          color: 'info',
          iconType: 'globe',
          tooltip: (
            <div>
              <strong>API Gateway</strong>
              <br />
              Requests: 12,450/s
              <br />
              Latency p99: 45ms
              <br />
              Error rate: 0.02%
            </div>
          ),
        },
      ],
      [
        'auth',
        {
          title: 'Auth Service',
          color: 'success',
          iconType: 'shield',
          tooltip: (
            <div>
              <strong>Auth Service</strong>
              <br />
              Requests: 8,200/s
              <br />
              Latency p99: 12ms
              <br />
              Error rate: 0.00%
            </div>
          ),
        },
      ],
      [
        'users',
        {
          title: 'User Service',
          color: 'warning',
          iconType: 'users',
          tooltip: (
            <div>
              <strong>User Service</strong>
              <br />
              Requests: 3,100/s
              <br />
              Latency p99: 120ms
              <br />
              Error rate: 1.20%
            </div>
          ),
        },
      ],
      [
        'db',
        {
          title: 'PostgreSQL',
          color: 'default',
          iconType: 'database',
          tooltip: (
            <div>
              <strong>PostgreSQL</strong>
              <br />
              Connections: 48/100
              <br />
              Query time p99: 85ms
            </div>
          ),
        },
      ],
    ]);

    const edges: GraphEdge[] = [
      ge('gateway', 'auth'),
      ge('gateway', 'users'),
      ge('users', 'db'),
      ge('auth', 'db'),
    ];

    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'layered', direction: 'DOWN' },
    });
  },
});

/** Shows Kubernetes workloads grouped by namespace. */
function namespacedWorkloadsData() {
  const workloads: Array<[string, string, Color?]> = [
    ['otel-demo/frontend-proxy', 'globe', 'info'],
    ['otel-demo/frontend', 'box'],
    ['otel-demo/checkout', 'box', 'warning'],
    ['otel-demo/cart', 'box'],
    ['otel-demo/valkey-cart', 'database'],
    ['otel-demo/kafka', 'database'],
    ['otel-demo/accounting', 'box'],
    ['kube-system/kube-dns', 'layers'],
    ['kube-system/metrics-server', 'box'],
    ['monitoring/collector', 'layers', 'error'],
    ['monitoring/clickhouse', 'database'],
  ];
  const nodes = new Map<string, GraphNode>(
    workloads.map(([id, iconType, color]) => [
      id,
      { title: id, iconType, color, group: id.slice(0, id.indexOf('/')) },
    ]),
  );
  // The vertex without a group label stays outside every box.
  nodes.set('internet', { title: 'internet', iconType: 'cloud' });

  const edges: GraphEdge[] = [
    ge('internet', 'otel-demo/frontend-proxy'),
    ge('otel-demo/frontend-proxy', 'otel-demo/frontend'),
    ge('otel-demo/frontend', 'otel-demo/checkout'),
    ge('otel-demo/frontend', 'otel-demo/cart'),
    ge('otel-demo/checkout', 'otel-demo/cart'),
    ge('otel-demo/cart', 'otel-demo/valkey-cart'),
    ge('otel-demo/checkout', 'otel-demo/kafka'),
    ge('otel-demo/accounting', 'otel-demo/kafka'),
    ge('otel-demo/frontend', 'kube-system/kube-dns'),
    ge('otel-demo/checkout', 'kube-system/kube-dns'),
    ge('otel-demo/frontend', 'monitoring/collector'),
    ge('otel-demo/checkout', 'monitoring/collector'),
    ge('monitoring/collector', 'monitoring/clickhouse'),
    ge('kube-system/metrics-server', 'monitoring/collector'),
  ];
  return { nodes, edges };
}

export const GroupedByNamespace = meta.story({
  name: 'Grouped by namespace',
  render() {
    const { nodes, edges } = namespacedWorkloadsData();
    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'layered', direction: 'RIGHT', chipSize: 'xs' },
    });
  },
});

export const GroupClick = meta.story({
  name: 'Group click',
  render() {
    const { nodes, edges } = namespacedWorkloadsData();
    return renderGraph({
      nodes,
      edges,
      layout: { algorithm: 'layered', direction: 'RIGHT', chipSize: 'xs' },
      groupAriaHasPopup: 'dialog',
      onGroupClick: (group: string) => {
        // eslint-disable-next-line no-console
        console.log('onGroupClick', group);
      },
    });
  },
});
