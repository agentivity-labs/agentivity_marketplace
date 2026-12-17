import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { authorOf, authorSlug, deriveRow, readDataUri, walk } from '../src/lib/format/template-file.mjs';
import { LIMITS, findSecrets, validateTemplate } from '../src/lib/format/validate-template.mjs';

// The real Templates are in ../agentivity_templates (the source): they must all pass (skipped if the folder is not there).
const templatesFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'agentivity_templates');

const agent = (id, name, extra = {}) => ({ kind: 'agent', id, name, entry: { id, name, role: `${name} does its part.`, tags: [], graph: { id: `g-${id}`, entryNode: 'n', nodes: [], connections: [] }, ...extra } });
const team = (id, name, memberIds) => ({
  kind: 'team',
  id,
  name,
  entry: { id, name, role: 'Turns a request into a result.', orchestratorId: 'manager-led', tags: ['solution'], members: memberIds.map((m, i) => ({ topologyPositionId: `p${i}`, memberEntityId: m, memberType: 'agent' })), connections: [] },
});
const png = `data:image/png;base64,${Buffer.alloc(1000).toString('base64')}`;

/** A small, valid Template: a team with two agents, one of which calls a workflow by name and reads a table. */
function valid() {
  return {
    schema: 'agentivity.template',
    schemaVersion: 1,
    id: 'seo-factory',
    version: '1.0.0',
    name: 'SEO factory',
    tagline: 'From keyword to published article.',
    description: 'A team that researches a keyword, writes the article and has it reviewed.',
    tags: ['seo', 'marketing'],
    language: 'en',
    cover: { dataUri: png, alt: 'A pen and a calendar' },
    author: { name: 'Agentivity', url: 'https://agentivity.io' },
    createdAt: '2026-10-09T10:00:00Z',
    root: { kind: 'team', id: 't1' },
    requires: { credentials: ['llm'], plugins: [] },
    entities: [
      team('t1', 'SEO team', ['a1', 'a2']),
      agent('a1', 'Writer', {
        graph: { id: 'g1', entryNode: 'n', connections: [], nodes: [{ id: 'n', nodeType: 'workflow.run', inputs: { workflow: 'Publish' } }, { id: 'tbl', nodeType: 'datatable.read', inputs: { table_id: 'd1' } }] },
      }),
      agent('a2', 'Reviewer'),
      { kind: 'workflow', id: 'w1', name: 'Publish', entry: { id: 'w1', name: 'Publish', entryNode: 's', nodes: [], connections: [] } },
      { kind: 'datatable', id: 'd1', name: 'Articles', entry: { id: 'd1', name: 'Articles', columns: [] } },
    ],
    data: { d1: { rows: [{ title: 'one' }] } },
  };
}

const codes = (file, options) => validateTemplate(file, options).problems.map((p) => p.code);
const without = (key) => {
  const file = valid();
  delete file[key];
  return file;
};

describe('a valid Template', () => {
  it('passes, with nothing to say', () => {
    const result = validateTemplate(valid(), { rawText: JSON.stringify(valid()) });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.warnings, []);
  });

  it('is accepted when a workflow is called by its name and a table by its id', () => {
    assert.deepEqual(codes(valid()), []);
  });

  it('is what the four real Templates are', () => {
    if (!fs.existsSync(templatesFolder)) return;
    for (const name of fs.readdirSync(templatesFolder).filter((f) => f.endsWith('.template.json'))) {
      const rawText = fs.readFileSync(path.join(templatesFolder, name), 'utf8');
      const result = validateTemplate(JSON.parse(rawText), { rawText });
      assert.equal(result.ok, true, `${name}: ${JSON.stringify(result.problems)}`);
    }
  });
});

describe('what is refused', () => {
  it('an unknown schema, a bad id, a bad version', () => {
    assert.ok(codes({ ...valid(), schema: 'other' }).includes('invalid_schema'));
    assert.ok(codes({ ...valid(), schemaVersion: 2 }).includes('invalid_schema_version'));
    assert.ok(codes({ ...valid(), id: 'Not A Slug!' }).includes('invalid_id'));
    assert.ok(codes({ ...valid(), version: 'one' }).includes('invalid_version'));
  });

  it('missing or out-of-range presentation fields', () => {
    assert.ok(codes({ ...valid(), name: 'ab' }).includes('invalid_name'));
    assert.ok(codes({ ...valid(), description: 'too short' }).includes('invalid_description'));
    assert.ok(codes({ ...valid(), tagline: 'x'.repeat(121) }).includes('tagline_too_long'));
    assert.ok(codes({ ...valid(), language: 'xx' }).includes('invalid_language'));
    assert.ok(codes({ ...valid(), author: { url: 'https://agentivity.io' } }).includes('author_required'));
    assert.ok(codes({ ...valid(), author: { name: 'Agentivity', url: 'http://agentivity.io' } }).includes('invalid_author_url'));
  });

  it('bad tags: too many, badly written, twice, or the label itself', () => {
    assert.ok(codes({ ...valid(), tags: Array.from({ length: LIMITS.maxTags + 1 }, (_, i) => `tag-${i}`) }).includes('too_many_tags'));
    assert.ok(codes({ ...valid(), tags: ['SEO Tools'] }).includes('invalid_tag'));
    assert.ok(codes({ ...valid(), tags: ['seo', 'seo'] }).includes('invalid_tag'));
    assert.ok(codes({ ...valid(), tags: ['solution'] }).includes('invalid_tag'));
  });

  it('duplicate entity ids, a missing root, a root of the wrong kind, a root without the solution tag', () => {
    const duplicated = valid();
    duplicated.entities.push(agent('a1', 'Twin'));
    assert.ok(codes(duplicated).includes('duplicate_entity'));
    assert.ok(codes({ ...valid(), root: { kind: 'team', id: 'nope' } }).includes('root_not_found'));
    assert.ok(codes({ ...valid(), root: { kind: 'workflow', id: 't1' } }).includes('invalid_root'));
    const untagged = valid();
    untagged.entities[0].entry.tags = [];
    assert.ok(codes(untagged).includes('root_not_solution'));
  });

  it('a reference that points outside the file: a team member, an agent node, a workflow, a table', () => {
    const member = valid();
    member.entities[0].entry.members.push({ topologyPositionId: 'p9', memberEntityId: 'ghost', memberType: 'agent' });
    assert.ok(codes(member).includes('reference_not_found'));

    const workflow = valid();
    workflow.entities[1].entry.graph.nodes[0].inputs.workflow = 'Unpublished';
    assert.match(validateTemplate(workflow).problems[0].message, /Unpublished/);

    const table = valid();
    table.entities[1].entry.graph.nodes[1].inputs.table_id = 'missing-table';
    assert.ok(codes(table).includes('reference_not_found'));

    const calling = valid();
    calling.entities[2].entry.graph.nodes = [{ id: 'x', nodeType: 'agentic_node', inputs: { agent_id: 'ghost' } }];
    assert.ok(codes(calling).includes('reference_not_found'));
  });

  it('a value computed at run time is not a reference to check', () => {
    const file = valid();
    file.entities[1].entry.graph.nodes[0].inputs.workflow = '{{ inputs.workflow }}';
    assert.deepEqual(codes(file), []);
  });

  it('a cover that is not a picture, or is too heavy', () => {
    assert.ok(codes({ ...valid(), cover: { dataUri: 'https://example.com/a.png' } }).includes('invalid_cover'));
    const heavy = `data:image/png;base64,${Buffer.alloc(LIMITS.coverBytes + 1).toString('base64')}`;
    assert.ok(codes({ ...valid(), cover: { dataUri: heavy } }).includes('cover_too_large'));
  });

  it('seed rows beyond the limits, and a file beyond 5 MB', () => {
    const rows = valid();
    rows.data.d1.rows = Array.from({ length: LIMITS.rowsPerTable + 1 }, (_, i) => ({ i }));
    assert.ok(codes(rows).includes('data_too_large'));
    assert.ok(codes(valid(), { rawText: 'x'.repeat(LIMITS.fileBytes + 1) }).includes('file_too_large'));
  });

  it('a secret, whatever the kind of key', () => {
    const file = valid();
    file.entities[2].entry.role = `Use this key: sk-ant-${'a1b2c3d4e5'.repeat(4)}`;
    const result = validateTemplate(file);
    assert.ok(result.problems.some((p) => p.code === 'secret_found' && /Anthropic/.test(p.message)));
    assert.ok(!JSON.stringify(result).includes('a1b2c3d4e5a1b2c3d4e5a1b2c3d4e5'), 'the key is never repeated whole');
    assert.equal(findSecrets('AKIAABCDEFGHIJKLMNOP').length, 1);
    assert.equal(findSecrets('-----BEGIN RSA PRIVATE KEY-----').length, 1);
    assert.equal(findSecrets('sk-your-api-key-goes-here-0000000000000000').length, 0, 'an obvious placeholder is not a secret');
  });

  it('nothing at all, or something that is not an object', () => {
    assert.deepEqual(codes(null), ['not_an_object']);
    assert.deepEqual(codes([]), ['not_an_object']);
    assert.ok(codes({}).length > 3);
  });
});

/** The valid Template, whose Writer also searches a Knowledge Base of files: the base travels without its path, to fill in. */
function withBase() {
  const file = valid();
  file.entities[1].entry.graph.nodes.push({ id: 'kb', nodeType: 'ai.knowledge.base', inputs: { knowledge_base_id: 'k1' } });
  file.entities.push({ kind: 'knowledgebase', id: 'k1', name: 'Manuals', toConfigure: ['path'], entry: { id: 'k1', name: 'Manuals', sourceType: 'files', settings: { pattern: '*.md' } } });
  return file;
}

describe('Knowledge Bases', () => {
  it('a Template carries the bases its agents search', () => {
    const result = validateTemplate(withBase());
    assert.deepEqual(result.problems, []);
  });

  it('a base a step points to must be in the file', () => {
    const file = withBase();
    file.entities.pop();
    const result = validateTemplate(file);
    assert.ok(result.problems.some((p) => p.code === 'reference_not_found' && p.message.includes('k1')));
  });

  it('a setting to fill in by whoever imports it does not travel', () => {
    const file = withBase();
    file.entities.at(-1).entry.settings.path = 'D:/acme/manuals';
    const result = validateTemplate(file);
    assert.ok(result.problems.some((p) => p.code === 'installation_setting' && p.message.includes('Manuals') && p.message.includes('path')));
  });

  it('what is to fill in is a list of setting names', () => {
    const file = withBase();
    file.entities.at(-1).toConfigure = 'path';
    assert.ok(codes(file).includes('invalid_entity'));
  });

  it('the marketplace counts them and lists them under the agent that searches them', () => {
    const stored = deriveRow(withBase(), { coverUrl: 'https://cdn.example/seo-factory.png?v=1', sizeBytes: 1234 });
    assert.equal(stored.counts.knowledgeBases, 1);
    assert.ok(stored.contents.some((c) => c.kind === 'knowledgebase' && c.name === 'Manuals' && c.depth === 2));
  });
});

describe('what is said without refusing', () => {
  it('warns about capitals on the root tag, the old "showcase" tag and a machine path', () => {
    const file = valid();
    file.entities[0].entry.tags = ['Solution'];
    file.tags = ['showcase'];
    file.entities[2].entry.role = 'Reads C:\\Users\\someone\\files';
    const result = validateTemplate(file);
    assert.equal(result.ok, true);
    assert.deepEqual(result.warnings.map((w) => w.code).sort(), ['local_path', 'root_tag_case', 'showcase_tag']);
  });
});

describe('the author', () => {
  it('is a slug: the id of the file when there is one, else the name written as a slug', () => {
    assert.equal(authorSlug({ name: 'Agentivity Labs' }), 'agentivity-labs');
    assert.equal(authorSlug({ id: 'agentivity', name: 'Agentivity Labs' }), 'agentivity');
    assert.equal(authorSlug({ name: 'Zoé & Co.' }), 'zoe-co');
  });

  it('gives the row of the authors table: the name and the website only', () => {
    assert.deepEqual(authorOf(valid()), { id: 'agentivity', name: 'Agentivity', url: 'https://agentivity.io' });
    const withoutUrl = valid();
    delete withoutUrl.author.url;
    assert.deepEqual(authorOf(withoutUrl), { id: 'agentivity', name: 'Agentivity' });
  });

  it('a name that gives no slug is refused', () => {
    assert.ok(codes({ ...valid(), author: { name: '!!' } }).includes('invalid_author'));
  });

  it('two Templates of one author point to the same row', () => {
    assert.equal(deriveRow(valid()).author_id, deriveRow({ ...valid(), id: 'other-template' }).author_id);
  });
});

describe('cycles', () => {
  it('teams that call each other are allowed and walked once', () => {
    const file = valid();
    file.entities.push(team('t2', 'Second team', ['a2']));
    file.entities[0].entry.members.push({ topologyPositionId: 'px', memberEntityId: 't2', memberType: 'team' });
    file.entities[5].entry.members.push({ topologyPositionId: 'py', memberEntityId: 't1', memberType: 'team' });
    assert.deepEqual(codes(file), []);
    const ids = walk(file).map((w) => w.item.id);
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe('what the marketplace stores', () => {
  const row = deriveRow(valid(), { coverUrl: 'https://cdn.example/seo-factory.png?v=1', sizeBytes: 1234 });

  it('the card fields come from the file', () => {
    assert.equal(row.slug, 'seo-factory');
    assert.equal(row.name, 'SEO factory');
    assert.ok(!('labels' in row) && !('department' in row), 'a Template is filtered with its tags only');
    assert.equal(row.author_id, 'agentivity');
    assert.deepEqual(row.tags, ['seo', 'marketing']);
    assert.equal(row.root_kind, 'team');
    assert.equal(row.root_name, 'SEO team');
    assert.equal(row.size_bytes, 1234);
    assert.deepEqual(row.requires, { credentials: ['llm'], plugins: [] });
    assert.equal(row.cover_url, 'https://cdn.example/seo-factory.png?v=1');
  });

  it('counts the entities by kind', () => {
    assert.deepEqual(row.counts, { agents: 2, teams: 1, workflows: 1, dataTables: 1, knowledgeBases: 0, solutions: 1 });
  });

  it('lists the content from the root, level after level, without the entries', () => {
    assert.deepEqual(row.contents.map((c) => [c.kind, c.name, c.depth]), [['team', 'SEO team', 0], ['agent', 'Writer', 1], ['agent', 'Reviewer', 1], ['workflow', 'Publish', 2], ['datatable', 'Articles', 2]]);
    assert.ok(row.contents.every((c) => !('entry' in c)));
  });

  it('the stored file has the URL of the cover and not the picture itself', () => {
    assert.equal(row.content.cover.imageUrl, 'https://cdn.example/seo-factory.png?v=1');
    assert.ok(!JSON.stringify(row.content).includes('base64'));
    assert.equal(row.content.entities.length, 5);
    assert.deepEqual(row.content.data.d1.rows, [{ title: 'one' }]);
  });

  it('the render input is the root as the old wrapper, with the other entities as members', () => {
    assert.equal(row.root_view.kind, 'team');
    assert.equal(JSON.parse(row.root_view.entryJson).id, 't1');
    assert.deepEqual(Object.keys(row.root_view.members).sort(), ['a1', 'a2', 'w1']);
    assert.deepEqual(row.root_view.members.a1, { kind: 'agent', name: 'Writer', role: 'Writer does its part.', tags: [] });
  });

  it('the hash changes with the content and with the cover, and not between two runs', () => {
    assert.equal(deriveRow(valid()).content_hash, deriveRow(valid()).content_hash);
    assert.notEqual(deriveRow({ ...valid(), version: '1.0.1' }).content_hash, deriveRow(valid()).content_hash);
    const other = valid();
    other.cover.dataUri = `data:image/png;base64,${Buffer.alloc(900).toString('base64')}`;
    assert.notEqual(deriveRow(other).content_hash, deriveRow(valid()).content_hash);
  });

  it('reads a data URI, and refuses anything else', () => {
    assert.equal(readDataUri(png).extension, 'png');
    assert.equal(readDataUri(png).bytes.length, 1000);
    assert.equal(readDataUri('data:text/html;base64,AAAA'), undefined);
  });
});

describe('several Solutions that work together', () => {
  /** A Service Desk: two teams, each a Solution, that share the agent a2 and the table d1. */
  function serviceDesk() {
    const file = valid();
    file.entities.push(team('t2', 'Resolution team', ['a2']));
    file.roots = [{ kind: 'team', id: 't1' }, { kind: 'team', id: 't2' }];
    return file;
  }

  it('passes, each Solution counted, the shared items listed once from the roots', () => {
    assert.deepEqual(codes(serviceDesk()), []);
    const row = deriveRow(serviceDesk(), { sizeBytes: 1 });
    assert.equal(row.counts.solutions, 2);
    assert.deepEqual(walk(serviceDesk()).filter((r) => r.depth === 0).map((r) => r.item.id), ['t1', 't2']);
    assert.equal(row.contents.filter((c) => c.id === 'a2').length, 1);
  });

  it('refuses a Solution that is not in the file, one that is not marked as a Solution, and roots that do not start with the root', () => {
    const missing = serviceDesk();
    missing.roots.push({ kind: 'team', id: 'nowhere' });
    assert.ok(codes(missing).includes('root_not_found'));

    const notMarked = serviceDesk();
    notMarked.entities.find((e) => e.id === 't2').entry.tags = [];
    assert.ok(codes(notMarked).includes('root_not_solution'));

    const wrongFirst = serviceDesk();
    wrongFirst.roots.reverse();
    assert.ok(codes(wrongFirst).includes('invalid_roots'));
  });
});
