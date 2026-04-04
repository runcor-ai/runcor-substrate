// Reality slice — queries the data cube for entities relevant to the current context

import type { DataCubeReader, RealitySlice } from './types.js';

/** Build a reality slice for a given context (event/prompt) */
export async function buildRealitySlice(
  context: string,
  dataCube: DataCubeReader | undefined,
): Promise<RealitySlice> {
  if (!dataCube) {
    return { entities: [], edges: [], conflicts: [], last_updated: new Date().toISOString() };
  }

  // Search data cube for relevant entities
  const entities = await dataCube.search(context);
  const limitedEntities = entities.slice(0, 10);

  // Get edges between found entities
  const entityIds = new Set(limitedEntities.map(e => e.id));
  const allEdges: RealitySlice['edges'] = [];

  for (const entity of limitedEntities) {
    const edges = dataCube.getEdges(entity.id);
    for (const edge of edges) {
      // Only include edges between entities in the slice
      if (entityIds.has(edge.from_id) && entityIds.has(edge.to_id)) {
        allEdges.push(edge);
      }
    }
  }

  // Separate conflicts
  const conflicts = allEdges
    .filter(e => e.type === 'conflicts')
    .map(e => ({ from_id: e.from_id, to_id: e.to_id, evidence: e.evidence }));

  return {
    entities: limitedEntities,
    edges: allEdges,
    conflicts,
    last_updated: dataCube.lastUpdated(),
  };
}

/** Render a reality slice as prompt text */
export function renderRealitySlice(slice: RealitySlice): string {
  if (slice.entities.length === 0) {
    return 'REALITY — No relevant entities found in the data cube.';
  }

  const lines: string[] = [`REALITY — Current state from the data cube. Updated: ${slice.last_updated}`];
  lines.push('');
  lines.push('Entities:');

  for (const entity of slice.entities) {
    const fields = Object.entries(entity.structured)
      .slice(0, 5)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join(', ');
    lines.push(`- ${entity.entity_type} [${entity.id.slice(0, 8)}] (confidence: ${entity.confidence.toFixed(2)})`);
    if (fields) lines.push(`  ${fields}`);
  }

  if (slice.edges.length > 0) {
    lines.push('');
    lines.push('Relationships:');
    for (const edge of slice.edges.filter(e => e.type !== 'conflicts').slice(0, 10)) {
      lines.push(`- ${edge.from_id.slice(0, 8)} → ${edge.type} → ${edge.to_id.slice(0, 8)} (${edge.weight.toFixed(2)})`);
    }
  }

  if (slice.conflicts.length > 0) {
    lines.push('');
    lines.push('Conflicts:');
    for (const conflict of slice.conflicts) {
      lines.push(`- ${conflict.from_id.slice(0, 8)} ↔ ${conflict.to_id.slice(0, 8)}: ${conflict.evidence}`);
    }
  }

  return lines.join('\n');
}
