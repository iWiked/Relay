export const usernamePattern = "[A-Za-z][A-Za-z0-9_]{2,23}";
export const usernameHelp =
  "Use 3–24 letters, numbers or underscores. Start with a letter.";
const valid = new RegExp("^" + usernamePattern + "$");
export function validUsername(value: string) {
  return valid.test(value);
}
