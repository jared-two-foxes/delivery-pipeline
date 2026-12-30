export function reviewStatus(feature, record) {
  if (!record) return 'not reviewed';
  const b = record.binding;
  if (!['checked', 'verified', 'accepted'].includes(feature.validation.status) ||
      record.instanceId !== feature.workflow.instance_id || b.feature_id !== feature.id ||
      b.head !== feature.head || b.baseline !== feature.base || b.branch !== feature.branch ||
      b.design_ref !== feature.design_ref || b.task_revision !== feature.task_revision ||
      record.validation !== feature.validation.current) return 'outdated';
  return record.result.status === 'PASSED' ? 'approved' :
    record.result.status === 'NEEDS_DESIGN' ? 'changes requested' : 'indeterminate';
}
