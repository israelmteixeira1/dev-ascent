/** PostgreSQL text and jsonb cannot store NUL or malformed UTF-16 losslessly. */
export const isPersistableText = (value: string): boolean =>
  !value.includes('\0') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
