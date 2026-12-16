// A word as a shell reads it: as it is when plain, else in single quotes. For the commands the workbench shows to copy.
const PLAIN_WORD = /^[A-Za-z0-9_./:=@+-]+$/;

export const shellWord = (word: string): string =>
    PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
