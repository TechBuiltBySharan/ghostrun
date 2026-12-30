import {describe, it, expect} from 'vitest';
import {assertCsv, parseCsv, bounded, stepTimeout} from '../../browser-data-actions';
describe('CSV data actions',()=>{
  it('handles BOM, quoted commas, escaped quotes and newlines',()=>{
    expect(parseCsv('\uFEFFa,b,c\r\n"quoted, comma","two""quote","line\nbreak"\r\n')).toEqual([['a','b','c'],['quoted, comma','two"quote','line\nbreak']]);
    expect(parseCsv('a,b\n,')).toEqual([['a','b'],['','']]);
  });
  it('exactly checks header and rows and reports no operand values',()=>{
    const headers=['name','email'], rows=[['Jane','jane.smyth@example.test']];
    expect(()=>assertCsv('name,email\nJane,jane.smith@example.test',headers,rows)).toThrow('masked values differ at row 1, column 1, character index 7');
    try {assertCsv('name,email\nJane,jane.smith@example.test',headers,rows);} catch(e){expect(String(e)).not.toContain('@');}
    expect(()=>assertCsv('name,email\nJane,jane.smyth@example.test',headers,rows)).not.toThrow();
    expect(()=>assertCsv('name,email',headers,rows)).toThrow(/row count mismatch/);
    expect(()=>parseCsv('"broken')).toThrow(/unterminated/);
  });
  it('enforces timeout, returns resolved promises',async()=>{
    await expect(bounded(Promise.resolve(5),100,'timeout')).resolves.toEqual(5);
    await expect(bounded(new Promise(()=>{}),10,'timeout')).rejects.toThrow('timeout');
    expect(()=>stepTimeout(0,'eval')).toThrow(/timeoutMs/);
  });
});
