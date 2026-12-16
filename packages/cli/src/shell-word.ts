// A word as a shell reads it: as it is when plain, else in single quotes. For the commands the workbench shows to copy.
// A leading `~/` stays plain so the shell still expands it in an assignment such as `CLAUDE_CONFIG_DIR=~/.claude-jig`.
const PLAIN_WORD = /^[A-Za-z0-9_./:=@+-]+$/;
const HOME_WORD = /^~(?:$|\/[A-Za-z0-9_./:=@+-]*)$/;

export const shellWord = (word: string): string =>
    PLAIN_WORD.test(word) || HOME_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
