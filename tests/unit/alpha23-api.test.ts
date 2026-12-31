import { describe,it,expect } from 'vitest';
import {requestRedirect,statusRange,safeLocationEvidence} from '../../http-options';
import {assertXlsx} from '../../xlsx-assert';
import {assertCsv} from '../../browser-data-actions';
// @ts-expect-error JS fixture module has no declaration
import {fixtureXlsx} from '../../scripts/qa23-api.mjs';
describe('alpha23 API and binary assertions',()=>{
 it('redirect opts preserve follow and validate manual',()=>{
  expect(requestRedirect(undefined)).toBe('follow');expect(requestRedirect('manual')).toBe('manual');expect(()=>requestRedirect('unexpected')).toThrow(/redirect must/);
  expect(safeLocationEvidence('/target?token=secret')).not.toContain('secret');
 });
 it('parses explicit range and retains legacy bounds',()=>{
  expect(statusRange('401-403',undefined,undefined)).toEqual([401,403]);expect(statusRange(undefined,201,204)).toEqual([201,204]);expect(()=>statusRange('403-401',undefined,undefined)).toThrow();
 });
 it('rejects XLSX in CSV and reads sheet cell values safely',async()=>{
  const buf=fixtureXlsx();expect(()=>assertCsv(buf,['Name'],[])).toThrow(/XLSX, not CSV/);
  await expect(assertXlsx(buf,'Sheet1',['Name','Count'],[['Alex',2]])).resolves.toBeUndefined();
  await expect(assertXlsx(buf,'Sheet1',['Name','Count'],[['not-disclosed',2]])).rejects.toThrow(/row 1, column 0/);
  await expect(assertXlsx(buf,'missing',['Name','Count'],[['Alex',2]])).rejects.toThrow(/sheet not found/);
 });
});
