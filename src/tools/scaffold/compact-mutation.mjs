// Full responses are validated above and retained by native callers. The model only
// needs an acknowledgement after a mutation; full list is an explicit diagnostic query.
// `requirements` is an optional unmapped-requirements query result, attached so missing
// coverage is actionable straight after the mutation that caused it. A failed query is
// `{error, retry}` and is reported as unknown coverage (`complete: null`), never as complete.
// `ownership` is the feature constraint ownership coverage (SA-702), reported the same way.
export function compactMutation(result, requirements, ownership) {
  if (!result.ok || ['list', 'summary', 'issue', 'select', 'design-select', 'requirements'].includes(result.operation)) return result;
  const f = result.data.feature, t = result.data.task;
  const coverage = requirements?.error
    ? { complete: null, error: requirements.error, retry: requirements.retry }
    : requirements && {
    complete: requirements.coverage.complete,
    problems: requirements.coverage.problems,
    unmapped: requirements.requirements.map(r => ({ id: r.id, missing: r.missing })),
  };
  const featureOwnership = ownership?.error
    ? { complete: null, error: ownership.error, retry: ownership.retry }
    : ownership && { complete: ownership.complete, problems: ownership.problems, unmapped: ownership.unmapped,
      items: ownership.items };
  return { ok: true, operation: result.operation, feature_id: result.feature_id,
    ...(result.task_id ? { task_id: result.task_id } : {}),
    data: { schema_version: 3, phase: f?.workflow.phase,
      task_revision: f?.task_revision, status: t?.status ?? f?.tasks?.[result.task_id]?.status,
      ...(coverage ? { coverage } : {}),
      ...(featureOwnership ? { feature_ownership: featureOwnership } : {}),
      next_query: { operation: 'summary', feature_id: result.feature_id } } };
}
