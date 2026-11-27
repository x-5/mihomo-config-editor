import basic from '../fixtures/basic.yaml?raw';
import listeners from '../fixtures/listeners.yaml?raw';
import chains from '../fixtures/providers-chains.yaml?raw';
import anchors from '../fixtures/anchors-merge.yaml?raw';
import cjk from '../fixtures/comments-cjk.yaml?raw';
import template from '../fixtures/official-template.yaml?raw';
import chainNode from '../fixtures/chain-node.yaml?raw';
import chainProvider from '../fixtures/chain-provider.yaml?raw';
import chainInline from '../fixtures/chain-inline-shared.yaml?raw';
import relay from '../fixtures/relay-legacy.yaml?raw';

/** Sample configs bundled from the test fixtures (no network). */
export const SAMPLES = [
  { file: 'basic.yaml', label: 'Basic: two nodes, two groups', text: basic },
  { file: 'listeners.yaml', label: 'Listeners and inbound routing', text: listeners },
  { file: 'providers-chains.yaml', label: 'Providers and dialer-proxy chains', text: chains },
  { file: 'anchors-merge.yaml', label: 'Anchors and merge keys', text: anchors },
  { file: 'comments-cjk.yaml', label: 'Comments and CJK names', text: cjk },
  { file: 'chain-node.yaml', label: 'Chains: node via node (2 and 3 hops)', text: chainNode },
  { file: 'chain-provider.yaml', label: 'Chains: groups fed by providers', text: chainProvider },
  { file: 'chain-inline-shared.yaml', label: 'Chains: group of inline nodes', text: chainInline },
  { file: 'relay-legacy.yaml', label: 'Legacy relay group (migrate it)', text: relay },
  { file: 'official-template.yaml', label: 'Official mihomo template (2,883 lines)', text: template },
];
