/** Published catalogs are immutable: retain every version and never reuse an ID for a different question. */
export const INTERVIEW_CATALOG_V1 = {
  version: 1,
  questions: [
    {
      id: 'introduction',
      prompt: 'Tell me about your background and a recent experience that shaped how you work as a developer.',
    },
    {
      id: 'challenge',
      prompt: 'Describe a difficult challenge you faced in a project. What did you do, and what was the outcome?',
    },
    {
      id: 'collaboration',
      prompt: 'Tell me about a time you disagreed with a teammate. How did you work together toward a resolution?',
    },
    {
      id: 'technical-decision',
      prompt:
        'Describe a technical decision you made when there were competing options. How did you weigh the trade-offs and what happened?',
    },
    {
      id: 'learning',
      prompt:
        'Tell me about a time you had to learn something unfamiliar for a project. How did you approach it and apply what you learned?',
    },
  ],
} as const;

export type InterviewQuestion = { readonly id: string; readonly prompt: string };
export type InterviewCatalog = { readonly version: number; readonly questions: readonly InterviewQuestion[] };
export const INTERVIEW_CATALOG = INTERVIEW_CATALOG_V1;

// Keep all published versions here so historical answers and retained receipts remain valid.
const publishedCatalogs: readonly InterviewCatalog[] = [INTERVIEW_CATALOG_V1];
export function getInterviewCatalog(version: number): InterviewCatalog | undefined {
  return publishedCatalogs.find((catalog) => catalog.version === version);
}
export function isPublishedInterviewQuestionId(id: string): boolean {
  return publishedCatalogs.some((catalog) => catalog.questions.some((question) => question.id === id));
}
