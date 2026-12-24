/** Every filing type has one "Filed by" slot, and every ref row resolves to a name. */
jest.mock('@/lib/haystack-client', () => ({}));
jest.mock('@/lib/indexed-db', () => ({}));

import { REF_TARGET_TABLE } from '@/lib/haystack/ref-keys';
import { PER_FILING_TYPE_KINDS } from '@/lib/filings/classify-entity-kind';
import { TAG_SPEC_BY_KIND, type EntityKind } from '../tag-spec';
import { inferPersonMarker } from '../tag-panel';

const FILING_KINDS = [
  'motion', 'motionAttachment', 'clerksRecord', 'reportersRecord',
  ...Object.keys(PER_FILING_TYPE_KINDS),
] as EntityKind[];

it.each(FILING_KINDS)('%s has one "Filed by" row for a person', (kind) => {
  const rows = TAG_SPEC_BY_KIND[kind].filter((s) => s.name === 'authoredBy');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ tier: 'ref', refTarget: 'person', label: 'Filed by' });
});

it('every row with a refTarget is in REF_TARGET_TABLE, or the panel shows a raw id', () => {
  const missing = new Set<string>();
  for (const specs of Object.values(TAG_SPEC_BY_KIND)) {
    // `scopeRef` has a target that depends on the row; `scopeRefTarget` resolves it.
    for (const s of specs) if (s.refTarget && s.name !== 'scopeRef' && !(s.name in REF_TARGET_TABLE)) missing.add(s.name);
  }
  expect([...missing]).toEqual([]);
});

it.each([
  ['signedBy', 'judge'],
  ['clerkRef', 'courtClerk'],
  ['reporterRef', 'courtReporter'],
  ['reporter', 'courtReporter'],
  ['judgeRef', 'judge'],
  ['authoredBy', undefined],
])('the picker for %s asks for role %s', (name, role) => {
  expect(inferPersonMarker(name)).toBe(role);
});
