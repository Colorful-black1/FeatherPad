import { expect, it } from 'vitest';
import type { FileRef } from '../../shared/contracts/files';
import { offerReadOnlyOpen } from './read-only-open';

const ref: FileRef = { grantId: 'fixture-grant' as FileRef['grantId'], relativePath: 'book.xlsx' };
const error = (code: 'IS_BINARY' | 'ENCODING_REQUIRED') => ({ code, message: 'fixture', retryable: false });

it('does not offer a text preview candidate for unsupported binary files', () => {
  expect(offerReadOnlyOpen([], ref, error('IS_BINARY'))).toEqual([]);
});

it('keeps the explicit read-only preview and encoding choices for unknown text encodings', () => {
  expect(offerReadOnlyOpen([], ref, error('ENCODING_REQUIRED'))).toEqual([{ ref, mode: 'text-preview' }]);
});
