import { describe, expect, it } from 'vitest';
import * as catalog from './interview-catalog';

describe('published interview catalogs', () => {
  it('retains the original version for historical interpretation and accepts its IDs', () => {
    const get = catalog.getInterviewCatalog;
    expect(get(1)).toEqual(catalog.INTERVIEW_CATALOG_V1);
    expect(get(999)).toBeUndefined();
    const ids = catalog.INTERVIEW_CATALOG_V1.questions.map((q) => q.id);
    expect(new Set(ids).size).toBe(5);
    for (const id of ids) expect(catalog.isPublishedInterviewQuestionId(id)).toBe(true);
    expect(catalog.isPublishedInterviewQuestionId('not-published')).toBe(false);
  });
});
