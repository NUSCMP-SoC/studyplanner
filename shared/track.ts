import type { Major, Module, RequirementRule } from './types';
import curriculum from './data/standard-curriculum.json';

/** Who a major's data is for: NUS College students, or everyone else in SoC. */
export type Track = 'nusc' | 'standard';

export const TRACK_LABELS: Record<Track, string> = { nusc: 'NUS College', standard: 'Non-NUSC' };

const NUSC_SUFFIX = '-nusc';
const STANDARD_SUFFIX = '-standard';

export const getTrack = (majorId: string): Track => (majorId.endsWith(STANDARD_SUFFIX) ? 'standard' : 'nusc');

export const majorsInTrack = (majors: Major[], track: Track): Major[] =>
  majors.filter((major) => getTrack(major.id) === track);

/** The same programme's id in another track. */
export const majorIdInTrack = (majorId: string, track: Track): string =>
  majorId.replace(/-(nusc|standard)$/, '') + (track === 'nusc' ? NUSC_SUFFIX : STANDARD_SUFFIX);

/** Programme restrictions and double degrees are authored against NUSC ids but
 * hold for the degree itself, whichever track the student is in. */
export const listsMajor = (nuscMajorIds: string[] | undefined, majorId: string): boolean =>
  nuscMajorIds?.includes(majorIdInTrack(majorId, 'nusc')) ?? false;

interface StandardProgramme {
  /** Course that fills the Digital Literacy pillar in place of the prescribed one. */
  digitalAlternative?: string;
  critique: Pick<RequirementRule, 'name' | 'fulfilledBy'>;
  data: Pick<RequirementRule, 'name' | 'fulfilledBy'>;
  /** Course codes for each of the eight semesters, in order. */
  plan: string[][];
}

const COMMON = 'soc-common';
const UE = 'unrestricted-electives';
const programmes: Record<string, StandardProgramme> = curriculum.programmes;
const commonCatalog: Record<string, Module> = curriculum.moduleCatalog;

const commonRequirements = (programme: StandardProgramme): RequirementRule[] => {
  const { interdisciplinary, crossDisciplinary } = curriculum;
  const rows: RequirementRule[] = [
    programme.critique,
    { name: 'Cultures and Connections (GEC)', fulfilledBy: ['GEC*'] },
    programme.data,
    { name: 'Singapore Studies (GES)', fulfilledBy: ['GES*'] },
    { name: 'Communities and Engagement (GEN)', fulfilledBy: ['GEN*'] },
    // Three courses in all: at least two ID, at most one CD.
    { name: 'Interdisciplinary courses (ID)', fulfilledBy: interdisciplinary, count: 2, allocationGroup: 'id-cd' },
    { name: 'Third ID or cross-disciplinary course (CD)', fulfilledBy: [...interdisciplinary, ...crossDisciplinary], allocationGroup: 'id-cd' },
  ];
  return rows.map((row) => ({ ...row, categoryId: COMMON }));
};

/** Derives the non-NUSC version of a major. Programme requirements are the same
 * degree rules, so they come from the NUSC data; only the NUS College block is
 * replaced, by the 40 MC SoC Common Curriculum, with the rest going to
 * Unrestricted Electives. Returns null for a programme with no authored plan. */
export const toStandardMajor = (nusc: Major): Major | null => {
  const programme = programmes[nusc.id.replace(/-nusc$/, '')];
  if (!programme) return null;

  const common = commonRequirements(programme);
  // Leaves out NUSC seminars and the NUSC sample plans' elective placeholders.
  const nuscPatterns = nusc.requirements.filter((row) => row.categoryId === 'nus-college').flatMap((row) => row.fulfilledBy);
  const isNuscOnly = ({ code, name }: Module) =>
    name.startsWith('Unrestricted Elective') ||
    (!commonCatalog[code] && nuscPatterns.some((pattern) =>
      pattern.endsWith('*') ? code.startsWith(pattern.slice(0, -1)) : code === pattern));
  const moduleCatalog: Record<string, Module> = {
    ...Object.fromEntries(Object.entries(nusc.moduleCatalog).filter(([, module]) => !isNuscOnly(module))),
    ...commonCatalog,
  };

  // A programme course that also fills a pillar (BT1101 in Business Analytics)
  // is booked under the common curriculum, so it leaves its programme category.
  const pillarCodes = new Set([...programme.critique.fulfilledBy, ...programme.data.fulfilledBy]);
  const movesToCommon = (row: RequirementRule) =>
    row.categoryId !== COMMON && row.categoryId !== 'nus-college' &&
    row.fulfilledBy.length > 0 && row.fulfilledBy.every((code) => pillarCodes.has(code));
  const movedMcs = (categoryId: string) =>
    nusc.requirements
      .filter((row) => row.categoryId === categoryId && movesToCommon(row))
      .reduce((sum, row) => sum + (nusc.moduleCatalog[row.fulfilledBy[0]]?.mcs ?? 0), 0);

  const categories = nusc.categories
    .filter((category) => category.id !== 'nus-college')
    .map((category) => ({
      ...category,
      mcTarget: category.id === COMMON ? curriculum.mcTarget : (category.mcTarget ?? 0) - movedMcs(category.id),
    }));
  const nonElective = categories.reduce((sum, category) => sum + (category.id === UE ? 0 : category.mcTarget), 0);

  const requirements = nusc.requirements.filter((row) => row.categoryId !== 'nus-college' && !movesToCommon(row));
  const alternative = programme.digitalAlternative;
  const digital = requirements.findIndex((row) => row.categoryId === COMMON && row.name.startsWith('Programming Methodology'));
  if (alternative && digital >= 0) {
    const row = requirements[digital];
    const fulfilledBy = [...row.fulfilledBy, alternative];
    requirements[digital] = { ...row, name: `Programming Methodology (${fulfilledBy.join(' / ')})`, fulfilledBy };
  }
  const lastCommon = requirements.map((row) => row.categoryId).lastIndexOf(COMMON);
  requirements.splice(lastCommon + 1, 0, ...common);

  const commonCodes = new Set([
    ...Object.keys(commonCatalog).filter((code) => !code.startsWith('UE')),
    ...requirements.filter((row) => row.categoryId === COMMON).flatMap((row) => row.fulfilledBy),
  ]);
  const programmeCategory = (code: string): string => {
    const planned = nusc.defaultPlan.find((entry) => entry.moduleCode === code)?.categoryId;
    if (planned) return planned;
    const row = requirements.find((req) => req.fulfilledBy.includes(code));
    return row?.categoryId ?? nusc.programmeElectives?.categoryId ?? nusc.breadthDepth?.categoryId ?? UE;
  };

  return {
    ...nusc,
    id: majorIdInTrack(nusc.id, 'standard'),
    label: nusc.label.replace(' (NUS College)', ''),
    categories: categories.map((category) =>
      category.id === UE ? { ...category, mcTarget: nusc.totalMcTarget - nonElective } : category),
    requirements,
    moduleCatalog,
    defaultPlan: programme.plan.flatMap((codes, index) =>
      codes.map((moduleCode) => ({
        year: Math.floor(index / 2) + 1,
        sem: (index % 2) + 1,
        moduleCode,
        categoryId: moduleCode.startsWith('UE') ? UE : commonCodes.has(moduleCode) ? COMMON : programmeCategory(moduleCode),
      }))),
  };
};
