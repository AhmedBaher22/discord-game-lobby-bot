import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'drizzle/', 'coverage/', 'node_modules/'] },
  ...tseslint.configs.recommended,
  {
    // Business rules stay testable without Discord: handlers call the domain, never the reverse.
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['discord.js', '@discordjs/*', '**/discord/**'],
              message: 'domain/ must not depend on Discord. Put Discord code in src/discord/.',
            },
          ],
        },
      ],
    },
  },
);
