export interface StackGroup {
  label: string;
  items: string[];
}

export const STACK_GROUPS: StackGroup[] = [
  {
    label: 'Backend',
    items: ['PHP', 'Laravel', 'Ruby on Rails', 'GraphQL (Lighthouse)', 'REST / XML APIs', 'SOLID & OOP'],
  },
  {
    label: 'Data & Messaging',
    items: ['MySQL', 'MSSQL', 'Redis', 'Elasticsearch', 'RabbitMQ', 'DB Normalization & Indexing'],
  },
  {
    label: 'Frontend & DevOps',
    items: ['Astro', 'TypeScript', 'JavaScript', 'Docker', 'AWS S3', 'Nginx / Apache', 'Cloudflare Workers'],
  },
];

export const ALL_TECH_STACK: string[] = STACK_GROUPS.flatMap((group) => group.items);
