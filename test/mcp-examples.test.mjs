import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLES_DIR = path.join(ROOT, 'docs', 'examples', 'mcp');
const GUIDE_PATH = path.join(ROOT, 'docs', 'mcp-ai-harnesses.md');

const EXPECTED_READ_TOOLS = [
  'graph_info',
  'list_topics',
  'search_evidence',
  'get_evidence',
  'search_catalog',
  'get_document',
  'search_products',
  'search_graph',
];

const SECRET_PATTERN = /(Bearer\s+[A-Za-z0-9._-]{12,}|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,}|ghu_[A-Za-z0-9]{16,})/;

test('all MCP example JSON files parse cleanly, target https://pharmasoins.ca/mcp, and embed no secrets', () => {
  const files = fs.readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith('.json')).sort();
  assert.ok(files.length >= 5, `Expected at least 5 MCP example JSON files, got ${files.length}`);

  for (const file of files) {
    const raw = fs.readFileSync(path.join(EXAMPLES_DIR, file), 'utf8');
    const parsed = JSON.parse(raw);
    const serialized = JSON.stringify(parsed);
    assert.ok(serialized.includes('https://pharmasoins.ca/mcp'), `${file} must point to https://pharmasoins.ca/mcp`);
    assert.equal(SECRET_PATTERN.test(raw), false, `${file} must not contain secrets or tokens`);
  }
});

test('docs/mcp-ai-harnesses.md covers all 8 read-only MCP tools, aipharmagent check, and embeds no secrets', () => {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');
  assert.equal(SECRET_PATTERN.test(guide), false, 'MCP guide must not contain real tokens or secrets');
  assert.ok(guide.includes('https://pharmasoins.ca/mcp'));
  assert.ok(guide.includes('aipharmagent'));
  for (const tool of EXPECTED_READ_TOOLS) {
    assert.ok(guide.includes(tool), `Missing MCP tool documentation for ${tool}`);
  }
});
