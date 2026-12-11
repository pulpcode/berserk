import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AuthoringConfirmationDetails } from '../src/web/AuthoringConfirmationDetails.js';
import type { AuthoringProposal } from '../src/contracts/authoring.js';
import { isMethodOnlyPackage } from '../src/contracts/skills.js';
import { methodFiles } from '../src/authoring/method-files.js';

const method = { path: 'SKILL.md', contentBase64: Buffer.from('---\r\nname: meeting-outline\r\ndescription: 交接纪要\r\n---\r\n正文\r\n').toString('base64') };

it.each(['template.j2', 'notes.template', 'rows.tsv'])('rejects invalid UTF-8 in allowed text path %s in both UI and save guard', path => {
  const binary = { path, contentBase64: Buffer.from([0xc3, 0x28]).toString('base64') };
  expect(isMethodOnlyPackage([method, binary], {})).toBe(false);
  expect(() => methodFiles([method, binary], {})).toThrow(expect.objectContaining({ code: 'AUTHORING_METHOD_ONLY' }));
  const text = { path, contentBase64: Buffer.from('日期\t记录').toString('base64') };
  expect(isMethodOnlyPackage([method, text], {})).toBe(true);
  expect(isMethodOnlyPackage([method, text], { runtime: 'node' })).toBe(false);
});

it('displays the declared Skill name in a UTF-8 BOM and CRLF review candidate', () => {
  const files = [{ path: method.path, contentBase64: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(method.contentBase64, 'base64')]).toString('base64') }];
  const proposal: AuthoringProposal = {
    schemaVersion: 1, proposalId: 'example', ownerUserId: 'admin', sessionId: 'chat', requestId: 'request',
    proposalDigest: 'a'.repeat(64), summary: '新建交接纪要', createdAt: '2026-12-08T00:00:00.000Z',
    candidate: { kind: 'skill', files, requirements: {} },
  };
  expect(renderToStaticMarkup(createElement(AuthoringConfirmationDetails, { proposal }))).toContain('<strong>meeting-outline</strong>');
});
