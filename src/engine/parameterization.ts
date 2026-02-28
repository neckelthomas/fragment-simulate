/**
 * Template parameterization utilities for Fragment schemas.
 *
 * Handles `{{paramName}}` substitution in strings and objects,
 * and parameter extraction from schema objects.
 *
 * Ported from @fragment/schema-validation/parameterization — standalone, zero dependencies.
 */

const PARAM_REGEX = /{{([^{}]*?)}}/g;

/**
 * Extract all `{{paramName}}` parameter names from a string.
 */
export const getStringParameters = (s: string): string[] => {
  return [...s.matchAll(PARAM_REGEX)]
    .map((match) => match[1].trim())
    .filter((param) => param !== '__proto__');
};

/**
 * Recursively fill `{{paramName}}` templates in a string or object.
 *
 * By default, throws on missing parameters. Set `allowMissing: true`
 * to leave unfilled templates in place.
 */
export const fillParams = <T>(
  obj: T,
  params: Record<string, string> = {},
  options: { allowMissing?: boolean; allowMissingInChildren?: boolean } = {
    allowMissing: false,
    allowMissingInChildren: true,
  }
): T => {
  if (typeof obj === 'string') {
    const tokens = obj.split(/(\{\{[^{}]+?\}\})/g);
    const missingParams = new Set<string>();
    const result = tokens
      .map((token) => {
        const match = token.match(/\{\{([^{}]+?)\}\}/);
        if (match) {
          const param = match[1];
          const paramValue = params[param];
          if (paramValue === undefined || paramValue === null) {
            missingParams.add(param);
            return token;
          }
          return paramValue;
        }
        return token;
      })
      .join('');
    if (!options.allowMissing && missingParams.size > 0) {
      throw new Error(
        `Failed to fill all parameters: ${obj} -> ${result}`
      );
    }
    return result as T;
  }
  if (typeof obj === 'object' && obj !== null) {
    if (Array.isArray(obj)) {
      return obj.map((value) => fillParams(value, params, options)) as T;
    }
    return Object.fromEntries(
      Object.entries(obj).map(([key, value]) => [
        key,
        fillParams(value, params, {
          ...options,
          allowMissing:
            key === 'children'
              ? options.allowMissingInChildren
              : options.allowMissing,
        }),
      ])
    ) as T;
  }
  return obj;
};

/**
 * Extract all parameter names used in a schema object (recursively).
 *
 * By default, skips parameters in `children` keys and `templatePath` keys.
 */
export const getSchemaObjectParameters = (
  obj: any,
  includeChildren: boolean = false
): string[] => {
  const params = new Set<string>();
  const walk = (o: any, includeChildrenFlag: boolean): void => {
    if (typeof o === 'string') {
      getStringParameters(o).forEach((p) => params.add(p));
    } else if (typeof o === 'object' && o !== null) {
      for (const key in o) {
        if (key !== 'templatePath' && (key !== 'children' || includeChildrenFlag)) {
          walk(o[key], includeChildrenFlag);
        }
      }
    }
  };
  walk(obj, includeChildren);
  return Array.from(params);
};
