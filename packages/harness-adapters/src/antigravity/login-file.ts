import { z } from 'zod';

/** The content of the token file that `agy login` writes. The CLI renews it by itself, each hour. */
export const TOKEN = 'YOKE_AGY_TOKEN';
export const API_KEY = 'GEMINI_API_KEY';
export const LOGIN_VARIABLES = [TOKEN, API_KEY];

/** What `agy login` writes. Relative to the CLI's home. */
export const TOKEN_FILE = '.gemini/antigravity-cli/antigravity-oauth-token-unified';

/** All that makes a HOME a signed in one. Without the empty file the CLI does not even look at the other. */
export const loginFiles = (token: string): Record<string, string> => ({
  [TOKEN_FILE]: token,
  [`${TOKEN_FILE}-session`]: '',
});

/** For every run of `agy`. Without a keyring it uses files anyway; this does not leave it to chance. */
export const CLI_ENV = {
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
  // The version is the one of the provider profile. The CLI only understands "true".
  AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
};

const LoginFile = z.object({
  token: z.object({ access_token: z.string().optional(), refresh_token: z.string().optional() }),
  id_token_email: z.string().optional(),
});

function parse(content: string): z.infer<typeof LoginFile> | undefined {
  try {
    return LoginFile.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}

/** Whether it holds a login that can be renewed, which each lasts for an hour otherwise. */
export const isRenewable = (content: string): boolean => Boolean(parse(content)?.token.refresh_token);

/** Whose login it is. The CLI leaves it out of a file that it renewed. */
export const loginEmail = (content: string): string | null => parse(content)?.id_token_email ?? null;
