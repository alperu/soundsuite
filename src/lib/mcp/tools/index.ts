import { BaseMCPTool } from './base-tool';
import { QueryCaseKnowledgeTool } from './query-case-knowledge';
import { QueryCaseGraphTool } from './query-case-graph';
import { ScanForPatternTool } from './scan-for-pattern';
import { RetrieveExhibitTool } from './retrieve-exhibit';
import { DetectContradictionsTool } from './detect-contradictions';
import { TrackClaimEvolutionTool } from './track-claim-evolution';
import { ExtractArgumentStructureTool } from './extract-argument-structure';
import { CompareArgumentStructuresTool } from './compare-argument-structures';
import { ReconstructTimelineTool } from './reconstruct-timeline';
import { ExtractObligationsTool } from './extract-obligations';
import { ExtractEntitiesTool } from './extract-entities';
import { AnalyzeCitationsTool } from './analyze-citations';
import { DetectPrivilegeTool } from './detect-privilege';
import { AnalyzeToneTool } from './analyze-tone';
import { SearchWorkflowsTool } from './search-workflows';
import { ListCasesTool } from './list-cases';
import { CorpusStatusTool } from './corpus-status';
import { ListMotionsTool } from './list-motions';
import { ListPeopleTool } from './list-people';
import { ResolveReferenceTool } from './resolve-reference';
import { GetChunkContextTool } from './get-chunk-context';
import { VerifyCitationTool } from './verify-citation';
import { FleetStatusTool } from './fleet-status';
import { RoleAssignmentsListTool } from './role-assignments-list';
import { getResearchTools } from './research-tools';
import { getPresetTools } from './preset-tools';
import { getRoutedReportTools } from './routed-report-tools';
import { getHaystackOpTools } from './haystack-ops';
import { getProfileTools } from './profile-tools';

export function getAllTools(): BaseMCPTool[] {
  return [
    // Profiles (docs/tasks/54-profiles.md): which data set the server reads,
    // and the switch. Both profiles, no LLM.
    ...getProfileTools(),
    // Haystack vendor ops (docs/PLAN-haystack-mcp-agentic-etl.md): generated
    // from the op catalogue. Read ops are both profiles; write and LLM ops are
    // routed-only and writes are further gated by SS_HAYSTACK_WRITE=1.
    ...getHaystackOpTools(),
    // Profile-scoped tools; see docs/tasks/06-mcp-two-profiles.md.
    // research_* — local evidence engine (both profiles, always local-only).
    ...getResearchTools(),
    // preset_* / routing_explain and research_report / report_* — routed only.
    ...getPresetTools(),
    ...getRoutedReportTools(),
    new QueryCaseKnowledgeTool(),
    new QueryCaseGraphTool(),
    new ScanForPatternTool(),
    new RetrieveExhibitTool(),
    new DetectContradictionsTool(),
    new TrackClaimEvolutionTool(),
    new ExtractArgumentStructureTool(),
    new CompareArgumentStructuresTool(),
    new ReconstructTimelineTool(),
    new ExtractObligationsTool(),
    new ExtractEntitiesTool(),
    new AnalyzeCitationsTool(),
    new DetectPrivilegeTool(),
    new AnalyzeToneTool(),
    new SearchWorkflowsTool(),
    // Discovery tools — hand out the ids every scoped tool requires
    // (docs/tasks/10-mcp-discovery-tools.md). No LLM; both profiles.
    new ListCasesTool(),
    // corpus_status — the denominator under every proven-absence claim
    // (docs/tasks/23-corpus-status-and-denominators.md). No LLM; both profiles.
    new CorpusStatusTool(),
    new ListMotionsTool(),
    new ListPeopleTool(),
    new ResolveReferenceTool(),
    // Read-only neighbour lookup around a chunk id (docs/tasks/19). No LLM;
    // both profiles. Never crosses a document boundary.
    new GetChunkContextTool(),
    // Quotations against the pages they cite (docs/tasks/91). No LLM; both profiles.
    new VerifyCitationTool(),
    // Fleet visibility (docs/tasks/30 Part 3). Read-only and `local`-only: the
    // payload is infrastructure detail (hostnames, ports, VRAM) and an absent
    // `profiles` would expose it to `routed` too. `category: 'search'` so they
    // answer on a degraded fleet — a status tool that fails closed when the
    // fleet is sick is useless exactly when it is wanted.
    new FleetStatusTool(),
    new RoleAssignmentsListTool(),
  ];
}

export { BaseMCPTool } from './base-tool';
export { QueryCaseKnowledgeTool } from './query-case-knowledge';
export { QueryCaseGraphTool } from './query-case-graph';
export { ScanForPatternTool } from './scan-for-pattern';
export { RetrieveExhibitTool } from './retrieve-exhibit';
export { DetectContradictionsTool } from './detect-contradictions';
export { TrackClaimEvolutionTool } from './track-claim-evolution';
export { ExtractArgumentStructureTool } from './extract-argument-structure';
export { CompareArgumentStructuresTool } from './compare-argument-structures';
export { ReconstructTimelineTool } from './reconstruct-timeline';
export { ExtractObligationsTool } from './extract-obligations';
export { ExtractEntitiesTool } from './extract-entities';
export { AnalyzeCitationsTool } from './analyze-citations';
export { DetectPrivilegeTool } from './detect-privilege';
export { AnalyzeToneTool } from './analyze-tone';
export { SearchWorkflowsTool } from './search-workflows';
export { ListCasesTool } from './list-cases';
export { CorpusStatusTool } from './corpus-status';
export { ListMotionsTool } from './list-motions';
export { ListPeopleTool } from './list-people';
export { ResolveReferenceTool } from './resolve-reference';
export { GetChunkContextTool } from './get-chunk-context';
export { VerifyCitationTool } from './verify-citation';
export { FleetStatusTool } from './fleet-status';
export { RoleAssignmentsListTool } from './role-assignments-list';
export { HaystackOpTool, getHaystackOpTools } from './haystack-ops';
export { ProfileListTool, ProfileUseTool, getProfileTools } from './profile-tools';
