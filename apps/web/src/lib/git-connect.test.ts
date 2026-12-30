import { expect, it } from 'vitest';
import { ApiError } from '../api/api-error.ts';
import { gitProblem } from './git-connect.ts';

it('names the permission that a token lacks, instead of a repository that is not there', () => {
  const problem = gitProblem(
    new ApiError('git_host_failed', 'refused', 422, {
      reason: 'permission_missing',
      permissions: ['Pull requests: Read and write'],
    }),
  );
  expect(problem?.title).toBe('The token lacks a permission');
  expect(problem?.description).toMatch(/^It needs “Pull requests: Read and write”\./);
});
