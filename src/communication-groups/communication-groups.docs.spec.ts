/**
 * Communication Groups (local application test 2026-12-13): the API documents describe the group endpoints' real
 * request bodies. A DTO class sharing its name with another module's (ResolveReportDto, Discussions) made the
 * generated documents show the other body for POST .../reports/{reportId}/resolve. Every body class here has its own name.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

type Schema = { properties?: Record<string, unknown>; required?: string[]; $ref?: string };
const doc = JSON.parse(readFileSync(join(__dirname, '../../docs/api/openapi.json'), 'utf8')) as {
  paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: Schema }> } }>>;
  components: { schemas: Record<string, Schema> };
};
const bodyOf = (path: string, method: string) => {
  const ref = doc.paths[path]?.[method]?.requestBody?.content['application/json']?.schema.$ref ?? '';
  return { name: ref.split('/').pop() ?? '', schema: doc.components.schemas[ref.split('/').pop() ?? ''] };
};

describe('Communication Groups: the API documents', () => {
  it('resolving a group report takes hideMessage and note (not the Discussions moderation body)', () => {
    const { name, schema } = bodyOf('/api/v1/communication-groups/{id}/reports/{reportId}/resolve', 'post');
    expect(name).toBe('ResolveGroupReportDto');
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(['hideMessage', 'note']);
    expect(schema.required ?? []).toEqual([]);
  });

  it('the Discussions moderation endpoint keeps its own body', () => {
    const { name, schema } = bodyOf('/api/v1/admin/moderation/reports/{id}/resolve', 'post');
    expect(name).toBe('ResolveReportDto');
    expect(schema.required).toEqual(['action']);
  });
});
