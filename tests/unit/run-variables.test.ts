import { describe, expect, it } from 'vitest';
import { graphNeedsPrivateEvidence, interpolateDeep, interpolateVariables, mergeRunVariables, parseEnvVariables, parseVariableArguments, VariableRedactor, safeEmailDifference } from '../../packages/security/src/run-variables';

describe('runtime variable resolution', () => {
  it('merges precedence with empty values, explicit CLI equals and safe own-key lookup', () => {
    const file = parseEnvVariables('# comment\r\nQA_EMAIL=file@example.test\r\nEMPTY=\r\nK=one=two\n');
    const explicit = parseVariableArguments(['run', 'fixture', '--var', 'QA_EMAIL=cli@example.test', '--var', 'K=a=b']);
    expect(mergeRunVariables({ QA_EMAIL: 'process@example.test' }, file, { QA_EMAIL: 'profile@example.test' }, explicit)).toMatchObject({ QA_EMAIL: 'cli@example.test', EMPTY: '', K: 'a=b' });
    expect(interpolateVariables('{{EMPTY}}', file)).toBe('');
    expect(() => interpolateVariables('{{toString}}', {})).toThrow('Unresolved variable: toString');
  });

  it('does not obscure unrelated status codes with unused ambient one-character secrets', () => {
    const r=new VariableRedactor();
    r.rememberVariables({AMBIENT_TOKEN:'0'},4);
    expect(r.mask('Expected status 201, got 200')).toBe('Expected status 201, got 200');
    r.rememberReferences({value:'{{QA_PASSWORD}}'},{QA_PASSWORD:'0'});
    expect(r.mask('password=0')).toBe('password=[REDACTED]');
  });
  it('fails missing variables and cycles, including nested payload, at interpolation time', () => {
    expect(() => interpolateVariables('{{QA_EMAIL}}', {})).toThrow('Unresolved variable: QA_EMAIL');
    expect(() => interpolateDeep({ nested: ['{{QA_EMAIL}}'] }, {})).toThrow('Unresolved variable: QA_EMAIL');
    expect(() => interpolateVariables('{{A}}', { A: '{{B}}', B: '{{A}}' })).toThrow('Unresolved variable: A');
    expect(interpolateVariables('{{A}}', { A: '{{B}}', B: 'resolved' })).toBe('resolved');
  });

  it('redacts known secrets in raw, URL encoded and JSON-escaped evidence, without changing originals', () => {
    const vars = { QA_PASSWORD: 's&t"z', SAFE: 'ordinary' };
    const redactor = new VariableRedactor();
    redactor.rememberVariables(vars);
    expect(redactor.mask('raw s&t"z encoded s%26t%22z json s&t\\"z ordinary')).toBe('raw [REDACTED] encoded [REDACTED] json [REDACTED] ordinary');
    expect(vars.QA_PASSWORD).toBe('s&t"z');
    expect(graphNeedsPrivateEvidence([{ action: 'fill', value: '{{QA_PASSWORD}}' }])).toBe(true);
    expect(graphNeedsPrivateEvidence([{ action: 'http:request', extract: { accessToken: '$.token' } }])).toBe(true);
    expect(graphNeedsPrivateEvidence([{ action: 'fill', selector: '#search', value: '{{QUERY}}' }])).toBe(false);
  });
});

describe('masked comparison diagnostics', () => {
  it('returns only a difference index, including prefix and domain mismatches', () => {
    expect(safeEmailDifference('Assertion expected jane.smith@example.test got jane.smyth@example.test')).toBe(' (masked email operands differ at character index 7, zero-based)');
    expect(safeEmailDifference('expected a@example.test got a@example.tests')).toContain('index 14');
    expect(safeEmailDifference('expected a@example.test got a@example.test')).toBe('');
    expect(safeEmailDifference('expected password-one got password-two')).toBe('');
    expect(safeEmailDifference('unrelated a@example.test b@example.test')).toBe('');
  });
});
