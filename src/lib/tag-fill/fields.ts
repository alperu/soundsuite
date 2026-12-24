/** The tags that tag-fill can propose. The route and the extractor share this list. */
export const HAYSTACK_TAG_FIELDS = [
  'filedOn',
  'receivedOn',
  'authoredBy',
  'judgeRef',
  'movantRef',
  'respondentRef',
  'reporterRef',
  'fileRef',
  'signedOn',
  'clerkRef',
] as const;

export type HaystackTagField = (typeof HAYSTACK_TAG_FIELDS)[number];
