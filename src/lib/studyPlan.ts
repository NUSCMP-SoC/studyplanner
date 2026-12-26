import { normalizeSpecialProgrammes, getNocDuration, getMceWaiverCount } from '@shared/pathways';
import { getTrack } from '@shared/track';
import type {
  Major,
  StudentSemester,
  PlacedModule,
  WaivedModule,
  FocusArea,
  SecondaryProgramme,
  RequirementRule,
  NocDuration,
  SpecialProgramme,
  DefaultPlanEntry,
} from '@shared/types';

export const semesterLabel = (year: number, sem: number): string => {
  if (sem === 1) return `Y${year}S1`;
  if (sem === 2) return `Y${year}S2`;
  if (sem === 3) return `Y${year} ST I`;
  if (sem === 4) return `Y${year} ST II`;
  return `Y${year}S${sem}`;
};

export const createEmptySemesters = (): StudentSemester[] =>
  [1, 2, 3, 4].flatMap((year) => [1, 2].map((sem) => ({ year, sem, modules: [] })));

export type PlanTemplate = 'standard' | 'poly-accelerated' | 'poly-balanced';

/** Advanced standing assumed by the polytechnic sample plans. */
const POLY_UE_MCS = 20;

/** Non-NUSC plans hold more electives than polytechnic credits cover, so only
 * 20 MC of placeholders go: the whole final semester when accelerating, or at
 * most one per semester per pass, latest first, when keeping four years. */
const standardPolyEntries = (major: Major, accelerated: boolean): DefaultPlanEntry[] => {
  const isElective = (entry: DefaultPlanEntry) => entry.categoryId === 'unrestricted-electives';
  if (accelerated) {
    return major.defaultPlan.filter((entry) => !(entry.year === 4 && entry.sem === 2 && isElective(entry)));
  }
  const entries = [...major.defaultPlan];
  let remaining = POLY_UE_MCS;
  while (remaining > 0 && entries.some(isElective)) {
    for (let term = 7; term >= 0 && remaining > 0; term--) {
      const index = entries.findIndex(
        (entry) => isElective(entry) && (entry.year - 1) * 2 + entry.sem - 1 === term,
      );
      if (index < 0) continue;
      remaining -= major.moduleCatalog[entries[index].moduleCode]?.mcs ?? 4;
      entries.splice(index, 1);
    }
  }
  return entries;
};

export const getPlanTemplateEntries = (
  major: Major,
  template: PlanTemplate = 'standard',
): DefaultPlanEntry[] => {
  if (template === 'standard') {
    return major.defaultPlan;
  }

  if (getTrack(major.id) === 'standard') {
    return standardPolyEntries(major, template === 'poly-accelerated');
  }

  // Both polytechnic plans drop generic unrestricted electives (pre-satisfied by 20 MC Poly APCs)
  const nonGenericEntries = major.defaultPlan.filter(
    (entry) => entry.categoryId !== 'unrestricted-electives' && !entry.moduleCode.startsWith('GEN'),
  );

  if (template === 'poly-balanced') {
    return nonGenericEntries;
  }

  // poly-accelerated (3.5 years / 7 semesters)
  // Shift courses scheduled in Year 4 Semester 2 to Year 4 Semester 1 or appropriate earlier slot
  const y4s2Entries = nonGenericEntries.filter((e) => e.year === 4 && e.sem === 2);
  const otherEntries = nonGenericEntries.filter((e) => !(e.year === 4 && e.sem === 2));

  if (major.id === 'computer-science-nusc') {
    // Y4S2 has NHS2030 and NST2015 -> both move to Y4S1 (making Y4S1 20 MC)
    return [
      ...otherEntries,
      ...y4s2Entries.map((e) => ({ ...e, year: 4, sem: 1 })),
    ];
  }

  if (major.id === 'artificial-intelligence-nusc') {
    // Y4S2 has NHS2030 and NST2015.
    // Move NST2015 to Y3S1 (which has space since GEN2001 was removed), and NHS2030 to Y4S1 (making Y4S1 20 MC)
    return [
      ...otherEntries,
      ...y4s2Entries.map((e) => {
        if (e.moduleCode === 'NST2015') return { ...e, year: 3, sem: 1 };
        return { ...e, year: 4, sem: 1 };
      }),
    ];
  }

  // For business-ai-systems-nusc, business-analytics-nusc, information-security-nusc:
  // NST2015 moves to Y2S2 (which had GEN2001/GEN2002 removed), and remaining Y4S2 courses move to Y4S1 (making Y4S1 20 MC)
  return [
    ...otherEntries,
    ...y4s2Entries.map((e) => {
      if (e.moduleCode === 'NST2015') return { ...e, year: 2, sem: 2 };
      return { ...e, year: 4, sem: 1 };
    }),
  ];
};

export const defaultPlanToSemesters = (
  major: Major,
  options: { lockedOnly?: boolean; template?: PlanTemplate } = {},
): StudentSemester[] => {
  const semesters = createEmptySemesters();
  const planEntries = options.template
    ? getPlanTemplateEntries(major, options.template)
    : major.defaultPlan;
  for (const entry of planEntries) {
    if (options.lockedOnly && !entry.locked) continue;
    const sem = semesters.find((s) => s.year === entry.year && s.sem === entry.sem);
    if (!sem) continue;
    const mod = major.moduleCatalog[entry.moduleCode];
    if (!mod) continue;
    sem.modules.push({ ...mod, categoryId: entry.categoryId });
  }
  return semesters;
};

export const upsertModule = (
  semesters: StudentSemester[],
  year: number,
  sem: number,
  module: PlacedModule,
  insertBeforeCode?: string,
): StudentSemester[] => {
  const withoutModule = semesters.map((s) => ({
    ...s,
    modules: s.modules.filter((m) => m.code !== module.code),
  }));
  return withoutModule.map((s) => {
    if (s.year !== year || s.sem !== sem) return s;
    const modules = [...s.modules];
    const insertIndex = insertBeforeCode
      ? modules.findIndex((m) => m.code === insertBeforeCode)
      : -1;
    if (insertIndex >= 0) modules.splice(insertIndex, 0, module);
    else modules.push(module);
    return { ...s, modules };
  });
};

export const removeModule = (
  semesters: StudentSemester[],
  moduleCode: string,
  target?: { year: number; sem: number },
): StudentSemester[] =>
  semesters.map((s) => {
    if (target && (s.year !== target.year || s.sem !== target.sem)) return s;
    return { ...s, modules: s.modules.filter((m) => m.code !== moduleCode) };
  });

export const isModuleLocked = (major: Major, moduleCode: string): boolean =>
  major.defaultPlan.some((entry) => entry.moduleCode === moduleCode && entry.locked);

export const renameModule = (
  semesters: StudentSemester[],
  oldCode: string,
  updates: PlacedModule,
): StudentSemester[] =>
  semesters.map((s) => ({
    ...s,
    modules: s.modules.map((m) => (m.code === oldCode ? { ...m, ...updates } : m)),
  }));

/** Moves a module and any same-semester linked modules together as one group.
 * The module being moved stays first in the target semester; linked modules are
 * appended after it so the semester order stays stable and predictable. */
export const moveLinkedModules = (
  major: Major,
  semesters: StudentSemester[],
  year: number,
  sem: number,
  module: PlacedModule,
  insertBeforeCode?: string,
): StudentSemester[] => {
  const group = major.sameSemesterGroups?.find((codes) => codes.includes(module.code));
  const codesToMove = group ? [module.code, ...group.filter((code) => code !== module.code)] : [module.code];
  let next = semesters;

  for (const code of codesToMove) {
    const currentModule = code === module.code
      ? module
      : next.flatMap((semester) => semester.modules).find((placed) => placed.code === code);
    if (!currentModule) continue;
    next = upsertModule(next, year, sem, currentModule, code === module.code ? insertBeforeCode : undefined);
  }

  return next;
};

/** Reassigns a placed module's `categoryId` in place, wherever it's currently
 * scheduled. Used when a manual requirement mapping links a module to a
 * requirement row (see `StudentPlan.requirementMappings`) — without this, a
 * module auto-categorized as Unrestricted Electives on first add (because its
 * code didn't match any `RequirementRule.fulfilledBy`) would stay tagged that
 * way even after being manually linked to satisfy a SoC Common Curriculum
 * requirement, so its MC would count toward the wrong category's target while
 * the requirement checklist shows it fulfilled. No-op if the code isn't
 * currently placed. */
export const recategorizeModule = (
  semesters: StudentSemester[],
  moduleCode: string,
  categoryId: string,
): StudentSemester[] =>
  semesters.map((s) => ({
    ...s,
    modules: s.modules.map((m) => (m.code === moduleCode ? { ...m, categoryId } : m)),
  }));

/** Same as {@link recategorizeModule} but for the waived-modules list, which
 * isn't shaped as `StudentSemester[]`. */
export const recategorizeWaivedModule = (
  waivedModules: WaivedModule[],
  moduleCode: string,
  categoryId: string,
): WaivedModule[] => waivedModules.map((m) => (m.code === moduleCode ? { ...m, categoryId } : m));

export const matchesFulfiller = (moduleCode: string, fulfiller: string): boolean =>
  fulfiller.endsWith('*') ? moduleCode.startsWith(fulfiller.slice(0, -1)) : moduleCode === fulfiller;

export const matchesAnyRequirement = (requirements: RequirementRule[], code: string): boolean =>
  requirements.some((req) =>
    !(req.excludedCodes ?? []).some(pattern => matchesFulfiller(code, pattern)) &&
    (req.fulfilledBy.some((fulfiller) => matchesFulfiller(code, fulfiller)) ||
      req.altGroups?.some(group => group.includes(code))),
  );

/**
 * Best-effort category for a module code, derived from the major's own structure:
 * default plan → requirement mapping → Breadth & Depth (focus areas, Industry
 * Experience, CS/IFS/CP depth) → prefix heuristics → Unrestricted Electives. Used
 * to auto-fill the category picker; the user can still override.
 */
export const autoCategoryId = (major: Major, code: string): string => {
  const c = code.trim().toUpperCase();
  const categoryExists = (id: string): string | undefined =>
    major.categories.find((cat) => cat.id === id)?.id;
  const fallback = major.categories[0]?.id ?? '';
  if (!c) return fallback;

  // 1. Fixed courses the plan already places in a bucket.
  const planned = major.defaultPlan.find((entry) => entry.moduleCode === c);
  if (planned) return planned.categoryId;

  // 1b. NOC courses (starts with ETP or TR) when NOC is declared
  if (categoryExists('noc') && /^(ETP|TR)\d/.test(c)) {
    return 'noc';
  }

  // 1c. The bridging course is taken as part of Unrestricted Electives.
  if (/^MA1301X?$/.test(c) && categoryExists('unrestricted-electives')) return 'unrestricted-electives';

  // 2. Courses named by a requirement rule.
  const req = major.requirements.find(
    (r) => r.categoryId && (r.fulfilledBy.some((f) => matchesFulfiller(c, f)) ||
      (major.nocCredits?.[c] !== undefined && r.altGroups?.some((group) => group.includes(c)))),
  );
  if (req?.categoryId && categoryExists(req.categoryId)) return req.categoryId;

  // 3. Breadth & Depth: focus-area courses, Industry Experience, or CS/IFS/CP depth.
  const bd = major.breadthDepth;
  if (bd && categoryExists(bd.categoryId)) {
    const inFocusArea = major.focusAreas?.some(
      (a) => a.primaries.includes(c) || a.electives?.includes(c),
    );
    const isIndustryExperience = bd.industryExperience.courses.includes(c) || bd.approvedCourses?.includes(c);
    const isDepth = bd.allowedPrefixes.some((p) => c.startsWith(p)) && courseLevel(c) >= 3000;
    if (inFocusArea || isIndustryExperience || isDepth) return bd.categoryId;
  }

  // 3b. Programme Electives: named elective categories or specialisation tracks.
  const pe = major.programmeElectives;
  if (pe && categoryExists(pe.categoryId)) {
    const inCategory = pe.categories.some((cat) => cat.courses.includes(c));
    const inSpecialisation = pe.specialisations?.some((s) => s.courses.includes(c));
    if (inCategory || inSpecialisation) return pe.categoryId;
  }

  // 3c. Secondary Programme prefixes (Second Majors / Minors)
  const SECONDARY_PREFIXES: Record<string, string[]> = {
    'economics': ['EC'],
    'psychology': ['PL'],
    'public-health': ['SPH'],
    'management': ['MNO', 'BSP', 'ACC'],
    'data-analytics': ['DSA'],
    'mathematics': ['MA'],
    'statistics': ['ST'],
    'quantitative-finance': ['QF'],
    'entrepreneurship': ['ETP', 'TR'],
  };

  const getSecondaryCat = (progId: string): string | undefined => {
    const idPart = progId.replace('second-major-', '').replace('minor-', '');
    const prefixes = SECONDARY_PREFIXES[idPart] || [idPart.toUpperCase().substring(0, 2)];
    if (prefixes.some((p) => c.startsWith(p))) {
      // Avoid stealing core math-sci courses
      if (['MA', 'ST'].some((p) => c.startsWith(p)) && ['MA1521', 'MA1522', 'ST2334', 'GEA1000N'].includes(c)) {
        return undefined;
      }
      return progId;
    }
    return undefined;
  };

  const activeSecondaryCats = major.categories.filter((cat) => cat.id.startsWith('second-major-') || cat.id.startsWith('minor-'));
  for (const sCat of activeSecondaryCats) {
    const catId = getSecondaryCat(sCat.id);
    if (catId) return catId;
  }

  // 4. Maths & sciences by prefix.
  if (/^(MA|ST|PC|LSM|CM|PH)\d/.test(c)) {
    const math = categoryExists('math-sciences');
    if (math) return math;
  }

  // 5. Anything else is an unrestricted elective.
  return categoryExists('unrestricted-electives') ?? fallback;
};

export interface RequirementStatus {
  name: string;
  fulfilled: boolean;
  categoryId?: string;
  have: number;
  need: number;
  info?: string;
}

/** Secondary programmes use the degree's elective space; their progress cards
 * do not reduce that space a second time. NOC-adjusted primary targets still apply. */
export const computeUeTarget = (major: Major): number => {
  const primaryTarget = major.categories
    .filter(cat => cat.id !== 'unrestricted-electives' &&
      !cat.id.startsWith('minor-') && !cat.id.startsWith('second-major-'))
    .reduce((total, cat) => total + (cat.mcTarget ?? 0), 0);
  return Math.max(0, major.totalMcTarget - primaryTarget);
};

export const computeRequirements = (
  source: Pick<Major, 'requirements'> & { id?: string },
  semesters: StudentSemester[],
  waivedModules: WaivedModule[] = [],
  requirementMappings: Record<string, string[]> = {},
  pathways: SpecialProgramme[] | SpecialProgramme | null = [],
  /** Exact course selections made by the allocation engine, keyed by row name. */
  selections?: Record<string, string[]>,
): RequirementStatus[] => {
  const specialProgrammes = normalizeSpecialProgrammes(pathways, pathways);
  const nocDuration = getNocDuration(specialProgrammes);
  const eligible = (m: PlacedModule) => !source.id || !m.excludedProgrammeIds?.includes(source.id);
  const plannedCodes = semesters.flatMap((s) => s.modules.filter(eligible).map((m) => m.code));
  const waivedCodes = waivedModules.filter(eligible).map((m) => m.code);
  const allCodes = Array.from(new Set([...plannedCodes, ...waivedCodes]));
  const modulesByCode = new Map([...semesters.flatMap(s => s.modules), ...waivedModules].map(m => [m.code, m]));
  const allocated = new Map<string, Set<string>>();
  return source.requirements.map((req) => {
    // Scanning `allCodes` keeps a mapped-but-removed module dormant: the link
    // survives in the plan, but only counts while the module is placed/waived.
    const mappedCodes = requirementMappings[req.name] ?? [];
    const selected = selections?.[req.name];
    const rowCodes = selected === undefined ? allCodes : allCodes.filter(code => selected.includes(code));
    const used = req.allocationGroup ? allocated.get(req.allocationGroup) ?? new Set<string>() : new Set<string>();
    let matchingCodes = rowCodes.filter(
      (code) =>
        !used.has(code) && !(req.excludedCodes ?? []).some(pattern => matchesFulfiller(code, pattern)) &&
        (req.fulfilledBy.some((fulfiller) => matchesFulfiller(code, fulfiller)) || mappedCodes.includes(code)),
    );
    if (req.name === 'Making Connections') {
      // A placed NEX course is credit; choosing the GEx chip alone is not.
      const gex = rowCodes.find(code => /^NEX\d/.test(code));
      if (gex && !matchingCodes.includes(gex)) matchingCodes.push(gex);
      let gexCount = 0;
      matchingCodes = matchingCodes.filter(code => !code.startsWith('NEX') || ++gexCount <= 1);
      const isPww = nocDuration === '6-month' || nocDuration === '1-year';
      const domainMin = isPww ? 1 : 2;
      const exchange = matchingCodes.filter(code => /^(NFB|NFC)/.test(code));
      const local = matchingCodes.filter(code => !exchange.includes(code));
      const hssDeficit = Math.max(0, domainMin - local.filter(code => code.startsWith('NHS')).length);
      const stDeficit = Math.max(0, domainMin - local.filter(code => code.startsWith('NST')).length);
      const priority = [
        ...exchange.filter(code => code.startsWith('NFB')).slice(0, hssDeficit),
        ...exchange.filter(code => code.startsWith('NFC')).slice(0, stDeficit),
        ...exchange,
      ];
      const accepted = new Set<string>();
      const perSemester = new Map<string, number>();
      for (const code of priority) {
        if (accepted.has(code)) continue;
        const semester = semesters.find(s => s.modules.some(m => m.code === code));
        const key = semester ? `${semester.year}:${semester.sem}` : 'transferred';
        if (isPww ? accepted.size >= 1 : (perSemester.get(key) ?? 0) >= 2) continue;
        accepted.add(code);
        perSemester.set(key, (perSemester.get(key) ?? 0) + 1);
      }
      matchingCodes = [...local, ...accepted];
    }
    const applicable = !req.whenCourse || allCodes.includes(req.whenCourse);
    const need = req.minUnits ?? req.count ?? 1;
    let matchCount = 0;
    const seenEquivalents = new Set<number>();
    for (const code of matchingCodes) {
      if (req.allocationGroup && matchCount >= need) break;
      const group = (req.equivalentGroups ?? []).findIndex(codes => codes.includes(code));
      if (group >= 0 && seenEquivalents.has(group)) continue;
      if (group >= 0) seenEquivalents.add(group);
      matchCount += req.minUnits !== undefined ? modulesByCode.get(code)?.mcs ?? 0 : 1;
      if (req.allocationGroup) used.add(code);
    }
    if (req.allocationGroup) allocated.set(req.allocationGroup, used);
    const codeSet = new Set(rowCodes.filter(code => !used.has(code) || matchingCodes.includes(code)));
    const altGroupSatisfied = (req.altGroups ?? []).some((group) => group.every((code) =>
      codeSet.has(code) && !(req.excludedCodes ?? []).some(pattern => matchesFulfiller(code, pattern))));
    const have = matchCount;
    const isGlobalPathwayReq = req.name.toLowerCase().includes('global pathway');
    const globalPathwaySatisfied = isGlobalPathwayReq && specialProgrammes.length > 0;
    let fulfilled = isGlobalPathwayReq ? globalPathwaySatisfied : !applicable || have >= need || altGroupSatisfied;
    let info: string | undefined = undefined;

    if (isGlobalPathwayReq && !fulfilled) {
      info = 'Select a Global Pathway in Settings → Pathways';
    }

    if (req.name === 'Making Connections') {
      const hssCount = matchingCodes.filter(code => code.startsWith('NHS') || code.startsWith('NFB')).length;
      const stCount = matchingCodes.filter(code => code.startsWith('NST') || code.startsWith('NFC')).length;
      const isNocWaiver = nocDuration === '6-month' || nocDuration === '1-year';
      const minDomain = isNocWaiver ? 1 : 2;
      const taughtHss = matchingCodes.some(code => code.startsWith('NHS'));
      const taughtSt = matchingCodes.some(code => code.startsWith('NST'));
      const needsTaught = isNocWaiver && (nocDuration === '1-year' ? !taughtHss && !taughtSt : !taughtHss || !taughtSt);
      if (hssCount < minDomain || stCount < minDomain) {
        fulfilled = false;
        info = `Need at least ${minDomain} HSS & ${minDomain} ST courses (${hssCount} HSS, ${stCount} ST on plan)`;
      } else if (needsTaught) {
        fulfilled = false;
        info = nocDuration === '1-year' ? 'Read at least one NHS/NST course in NUSC' : 'Read at least one NHS and one NST course in NUSC';

      }
    }

    return {
      name: req.name,
      fulfilled,
      categoryId: req.categoryId,
      have: isGlobalPathwayReq ? (globalPathwaySatisfied ? need : 0) : (!applicable || altGroupSatisfied) ? need : have,
      need,
      info,
    };
  });
};

export interface DoubleCountStatus {
  doubleCountMc: number;
  /** secondary.mcTarget * 0.4 — 16 MC for a second major, 8 MC for a minor
   * at NUS's standard 40/20 MC sizes. Derived, never hard-coded. */
  capMc: number;
  warn: boolean;
  doubleCountedCodes: string[];
}

/** @deprecated Eligibility-only estimate. Use allocateRequirements for actual sharing.
 * Whether each already-placed module (which belongs to the primary major by
 * construction) also satisfies the secondary programme's own requirements.
 * There is deliberately no `primary: Major` parameter here: many primary
 * categories (e.g. math-sciences, unrestricted electives) carry an MC target
 * but no named RequirementRule row, so "satisfies a primary requirement"
 * would silently miss legitimate double-counting. */
export const computeDoubleCount = (
  secondary: SecondaryProgramme,
  semesters: StudentSemester[],
  waivedModules: WaivedModule[] = [],
): DoubleCountStatus => {
  const allModules = [...semesters.flatMap((s) => s.modules), ...waivedModules];
  const byCode = new Map<string, PlacedModule>();
  for (const m of allModules) if (!byCode.has(m.code)) byCode.set(m.code, m);

  // A course is only double-counted with the primary major if it fulfills a secondary requirement
  // AND is booked to a primary major category (not Unrestricted Electives or a secondary container).
  const doubleCountedCodes = [...byCode.entries()]
    .filter(([code, m]) =>
      !m.excludedProgrammeIds?.includes(secondary.id) &&
      m.categoryId !== 'unrestricted-electives' &&
      !m.categoryId.startsWith('second-major-') &&
      !m.categoryId.startsWith('minor-') &&
      matchesAnyRequirement(secondary.requirements, code),
    )
    .map(([code]) => code);
  const doubleCountMc = doubleCountedCodes.reduce((sum, code) => sum + (byCode.get(code)?.mcs ?? 0), 0);
  const capMc = secondary.mcTarget * 0.4;

  return { doubleCountMc, capMc, warn: doubleCountMc > capMc, doubleCountedCodes };
};

/** @deprecated Eligibility-only estimate. Use AllocationReport.conflicts for actual conflicts.
 * Codes that satisfy ≥1 requirement in 2 or more declared secondary
 * programmes at once (1 implicit primary count + 2 secondary counts = 3).
 * NUS explicitly forbids this. */
export const computeTripleCountedCodes = (
  secondaries: SecondaryProgramme[],
  semesters: StudentSemester[],
  waivedModules: WaivedModule[] = [],
): string[] => {
  const allModules = [...semesters.flatMap((s) => s.modules), ...waivedModules];
  const codes = Array.from(new Set(allModules.map((m) => m.code)));
  return codes.filter(
    (code) => secondaries.filter((secondary) => !allModules.find(m => m.code === code)?.excludedProgrammeIds?.includes(secondary.id) && matchesAnyRequirement(secondary.requirements, code)).length >= 2,
  );
};

/** Applies NOC (NUS Overseas Colleges) Programme-With-Waivers adjustments to a
 * major: reduces the "Making Connections" requirement's `count` by the waived
 * amount, and moves the freed MC from `nus-college` to `unrestricted-electives`
 * so `totalMcTarget` stays fixed. NOC waives NUSC requirements ONLY — SoC/
 * Faculty common curriculum (`soc-common`) is untouched, per the official NUSC
 * FAQ: "the waiver ... is for NUSC requirements only." A major with no
 * `nus-college` category or no "Making Connections" row (i.e. not modeled with
 * the NUSC block at all) is returned unchanged. Returns `major` unchanged
 * when `duration` is nullish. Three-month NOC grants no MCE waivers.
 * Faculty targets and Industry Experience are checked against actual courses. */
export const applyNocAdjustment = (major: Major, duration?: NocDuration | null): Major => {
  if (!duration) return major;
  const waiverCount = getMceWaiverCount([`noc-${duration}` as SpecialProgramme]);
  const rule = { wavered: waiverCount, freedMc: waiverCount * 4 };
  const mceIndex = major.requirements.findIndex(
    (r) => r.categoryId === 'nus-college' && r.name.startsWith('Making Connections'),
  );
  const hasNusCollege = major.categories.some((c) => c.id === 'nus-college');
  if (mceIndex === -1 || !hasNusCollege) return major;

  const mceReq = major.requirements[mceIndex];
  const newCount = Math.max(0, (mceReq.count ?? 1) - rule.wavered);

  let categories = major.categories.map(cat =>
    cat.id === 'nus-college' && cat.mcTarget !== undefined
      ? { ...cat, mcTarget: Math.max(0, cat.mcTarget - rule.freedMc) }
      : cat,
  );

  // Balance remaining MCs against unrestricted-electives to keep totalMcTarget fixed at 160.
  const hasUe = categories.some((c) => c.id === 'unrestricted-electives');
  if (hasUe) {
    const nonUeSum = categories
      .filter((c) => c.id !== 'unrestricted-electives')
      .reduce((s, c) => s + (c.mcTarget ?? 0), 0);
    categories = categories.map((cat) =>
      cat.id === 'unrestricted-electives'
        ? { ...cat, mcTarget: Math.max(0, major.totalMcTarget - nonUeSum) }
        : cat,
    );
  }

  return {
    ...major,
    categories,
    requirements: major.requirements.map((r, i) => (i === mceIndex ? { ...r, count: newCount } : r)),
  };
};

/** Derives the NUS course level from a code, e.g. "CS4231" -> 4000, "CS2103T" -> 2000. */
export const courseLevel = (code: string): number => {
  const digits = code.toUpperCase().replace(/^[A-Z]+/, '').match(/^\d+/)?.[0];
  return digits ? Math.floor(parseInt(digits, 10) / 1000) * 1000 : 0;
};

const UE_CATEGORY = 'unrestricted-electives';
const isProgrammeCategory = (id: string): boolean =>
  !['soc-common', 'nus-college', UE_CATEGORY].includes(id) && !/^(second-major|minor)-/.test(id);

/** Units a course adds to its own category; NOC courses can be capped there. */
const programmeUnits = (major: Major, module: PlacedModule): number =>
  isProgrammeCategory(module.categoryId)
    ? Math.min(module.mcs, major.nocCredits?.[module.code] ?? module.mcs)
    : module.mcs;

/** Where a placed course's units go: its own category, with anything over the
 * NOC cap counted as Unrestricted Electives. */
export const creditSplit = (major: Major, module: PlacedModule): { categoryId: string; mcs: number }[] => {
  const counted = programmeUnits(major, module);
  const own = { categoryId: module.categoryId, mcs: counted };
  return counted === module.mcs ? [own] : [own, { categoryId: UE_CATEGORY, mcs: module.mcs - counted }];
};

export interface FocusAreaStatus {
  id: string;
  label: string;
  /** Distinct primaries the student has placed or waived, in code order. */
  matched: string[];
  /** Of the matched primaries, those at level-4000 or above. */
  seniorMatched: string[];
  need: number;
  needSenior: number;
  fulfilled: boolean;
}

const computeFocusAreaStatus = (area: FocusArea, codes: Set<string>): FocusAreaStatus => {
  const need = area.minCourses ?? 3;
  const needSenior = area.minSeniorCourses ?? 1;
  const matched = area.primaries.filter((code) => codes.has(code));
  const seniorMatched = matched.filter((code) => courseLevel(code) >= 4000);
  return {
    id: area.id,
    label: area.label,
    matched,
    seniorMatched,
    need,
    needSenior,
    fulfilled: matched.length >= need && seniorMatched.length >= needSenior,
  };
};

/**
 * Progress toward each focus area, sorted most-complete first. A CS student needs to
 * satisfy just one, so `anyFulfilled` reflects the overall Focus Area requirement.
 */
export const computeFocusAreas = (
  major: Major,
  semesters: StudentSemester[],
  waivedModules: WaivedModule[] = [],
): { areas: FocusAreaStatus[]; anyFulfilled: boolean } => {
  if (!major.focusAreas?.length) return { areas: [], anyFulfilled: false };
  const codes = new Set([
    ...semesters.flatMap((s) => s.modules.map((m) => m.code)),
    ...waivedModules.map((m) => m.code),
  ]);
  const areas = major.focusAreas
    .map((area) => computeFocusAreaStatus(area, codes))
    .sort((a, b) => {
      if (a.fulfilled !== b.fulfilled) return a.fulfilled ? -1 : 1;
      if (b.matched.length !== a.matched.length) return b.matched.length - a.matched.length;
      return b.seniorMatched.length - a.seniorMatched.length;
    });
  return { areas, anyFulfilled: areas.some((a) => a.fulfilled) };
};

export interface ConstraintStatus {
  id: string;
  /** Full descriptive label (used for tooltips/accessibility). */
  label: string;
  /** Compact label for chip display, e.g. "L4000+". */
  short: string;
  /** Short progress/context string, e.g. "8/12u". */
  detail?: string;
  fulfilled: boolean;
  /** True when the constraint is actively violated (e.g. a cap exceeded). */
  warn?: boolean;
}

export interface BreadthDepthStatus {
  totalUnits: number;
  targetUnits: number;
  constraints: ConstraintStatus[];
  /** Codes tagged to Breadth & Depth that break the coding restriction. */
  codingViolations: string[];
}

/** Evaluates the full multi-constraint Breadth & Depth requirement. Constraints
 * are checked over courses tagged with the configured category; the focus-area
 * constraint reuses {@link computeFocusAreas}, which scans the whole plan so a
 * foundation course in an area's primaries still counts. */
export const computeBreadthDepth = (
  major: Major,
  semesters: StudentSemester[],
  waivedModules: WaivedModule[] = [],
): BreadthDepthStatus | null => {
  const cfg = major.breadthDepth;
  if (!cfg) return null;

  const tagged = [...semesters.flatMap((s) => s.modules), ...waivedModules].filter(
    (m) => m.categoryId === cfg.categoryId,
  );
  const byCode = new Map<string, PlacedModule>();
  for (const m of tagged) if (!byCode.has(m.code)) byCode.set(m.code, m);
  const all = [...byCode.values()];

  const ieCodes = new Set(cfg.industryExperience.courses);
  const sum = (list: PlacedModule[]) => list.reduce((n, m) => n + programmeUnits(major, m), 0);
  const ie = all.filter((m) => ieCodes.has(m.code));
  const nonIe = all.filter((m) => !ieCodes.has(m.code));

  const totalUnits = sum(all);
  const level4000Units = sum(all.filter((m) => courseLevel(m.code) >= 4000));
  const ieUnits = sum(ie);
  const cpUnits = sum(nonIe.filter((m) => m.code.startsWith(cfg.cpPrefix)));
  const codingViolations = nonIe
    .filter((m) => !cfg.allowedPrefixes.some((p) => m.code.startsWith(p)) && !cfg.approvedCourses?.includes(m.code))
    .map((m) => m.code);

  const dissCode = cfg.industryExperience.dissertationAlternative;
  const hasDissertation = dissCode ? all.some((m) => m.code === dissCode) : false;
  const { minUnits, maxUnits } = cfg.industryExperience;

  const constraints: ConstraintStatus[] = [];

  // A major uses exactly one of these two mechanisms to gate its "pick technical
  // depth" constraint: named Focus Areas (CS) or a flat technical-electives list (AI).
  if (major.focusAreas?.length) {
    const { anyFulfilled: focusDone } = computeFocusAreas(major, semesters, waivedModules);
    constraints.push({
      id: 'focus-area',
      label: 'Complete a CS Focus Area',
      short: 'Focus area',
      fulfilled: focusDone,
    });
  } else if (cfg.technicalElectives) {
    const teCodes = new Set(cfg.technicalElectives.courses);
    const teUnits = sum(all.filter((m) => teCodes.has(m.code)));
    constraints.push({
      id: 'technical-electives',
      label: `≥ ${cfg.technicalElectives.minUnits} units from the Technical Electives list`,
      short: 'Tech electives',
      detail: `${teUnits}/${cfg.technicalElectives.minUnits}u`,
      fulfilled: teUnits >= cfg.technicalElectives.minUnits,
    });
  }

  constraints.push(
    {
      id: 'level-4000',
      label: `≥ ${cfg.minLevel4000Units} units at level-4000+`,
      short: 'L4000+',
      detail: `${level4000Units}/${cfg.minLevel4000Units}u`,
      fulfilled: level4000Units >= cfg.minLevel4000Units,
    },
    {
      id: 'industry-experience',
      label: 'Industry Experience (6–12 units, or CP4101 dissertation)',
      short: 'Industry exp',
      detail: major.categories.some((c) => c.id === 'noc')
        ? 'satisfied via NOC'
        : (hasDissertation ? `via ${dissCode}` : `${ieUnits}/${minUnits}–${maxUnits}u`),
      fulfilled: major.categories.some((c) => c.id === 'noc') || hasDissertation || (ieUnits >= minUnits && ieUnits <= maxUnits),
      warn: !major.categories.some((c) => c.id === 'noc') && !hasDissertation && ieUnits > maxUnits,
    },
    {
      id: 'coding',
      label: `Non-IE courses must be ${cfg.allowedPrefixes.join('/')}-coded`,
      short: `${cfg.allowedPrefixes.join('/')} only`,
      detail: codingViolations.length > 0 ? `${codingViolations.join(', ')} ✕` : undefined,
      fulfilled: codingViolations.length === 0,
      warn: codingViolations.length > 0,
    },
    {
      id: 'cp-cap',
      label: `≤ ${cfg.maxCpUnits} units ${cfg.cpPrefix}-coded (excl. Industry Experience)`,
      short: `${cfg.cpPrefix} ≤${cfg.maxCpUnits}u`,
      detail: `${cpUnits}/${cfg.maxCpUnits}u`,
      fulfilled: cpUnits <= cfg.maxCpUnits,
      warn: cpUnits > cfg.maxCpUnits,
    },
    {
      id: 'total',
      label: `${cfg.totalUnits} units total`,
      short: 'Total',
      detail: `${totalUnits}/${cfg.totalUnits}u`,
      fulfilled: totalUnits >= cfg.totalUnits,
    },
  );

  return { totalUnits, targetUnits: cfg.totalUnits, constraints, codingViolations };
};

/** Degree-wide rules that sit outside any one category. The dissertation is
 * only needed for Highest Distinction, so leaving it out is not a warning. */
export const computeDegreeRules = (
  major: Major,
  semesters: StudentSemester[],
  apcUnits = 0,
): ConstraintStatus[] => {
  const rules: ConstraintStatus[] = [];
  const placed = semesters.flatMap((s) => s.modules);
  const inProgramme = placed.filter((m) => isProgrammeCategory(m.categoryId));

  const programmeTarget = major.categories
    .filter((c) => isProgrammeCategory(c.id))
    .reduce((n, c) => n + (c.mcTarget ?? 0), 0);
  const cap = programmeTarget / 5;
  const senior = inProgramme.filter((m) => courseLevel(m.code) >= 5000).reduce((n, m) => n + m.mcs, 0);
  rules.push({
    id: 'level-cap',
    label: 'At least 80% of programme units must be at level 1000 to 4000',
    short: 'Level 5000+',
    detail: `${senior}/${Math.floor(cap)}u max`,
    fulfilled: senior <= cap,
    warn: senior > cap,
  });

  const dissertation = major.dissertation;
  if (dissertation) {
    const { code, minUnitsBefore, minSemestersBefore } = dissertation;
    const start = semesters
      .filter((s) => s.modules.some((m) => m.code === code))
      .sort((a, b) => a.year - b.year || a.sem - b.sem)[0];
    rules.push({
      id: 'highest-distinction',
      label: `Honours (Highest Distinction) requires passing ${code}`,
      short: 'Highest Distinction',
      detail: start ? `${code} planned` : `needs ${code}`,
      fulfilled: Boolean(start),
    });

    const industryCourses = new Set(
      major.breadthDepth?.industryExperience.courses ??
        major.requirements.filter((r) => r.fulfilledBy.includes(code)).flatMap((r) => r.fulfilledBy.filter((c) => c !== code)),
    );
    if (start && !placed.some((m) => industryCourses.has(m.code))) {
      const isBefore = (s: StudentSemester) => s.year < start.year || (s.year === start.year && s.sem < start.sem);
      const unitsBefore = apcUnits + semesters.filter(isBefore).flatMap((s) => s.modules).reduce((n, m) => n + m.mcs, 0);
      // Special terms are numbered 3 and 4, so only sems 1 and 2 are counted.
      const semestersBefore = (start.year - 1) * 2 + Math.min(start.sem, 3) - 1;
      const early = unitsBefore < (minUnitsBefore ?? 0) || semestersBefore < (minSemestersBefore ?? 0);
      const timing = minUnitsBefore ? `${minUnitsBefore} units completed` : `${minSemestersBefore} semesters completed`;
      rules.push({
        id: 'dissertation-replaces-industry',
        label: `Replacing Industry Experience with ${code} needs a GPA of 4.00 or higher, with ${timing} first`,
        short: `${code} for Industry Experience`,
        detail: early
          ? minUnitsBefore ? `${unitsBefore}/${minUnitsBefore}u before it` : `starts before semester ${(minSemestersBefore ?? 0) + 1}`
          : 'needs GPA 4.00+',
        fulfilled: !early,
        warn: early,
      });
    }
  }

  for (const module of inProgramme) {
    const [own, rest] = creditSplit(major, module);
    if (rest) rules.push({
      id: `noc-${module.code}`,
      label: `${own.mcs} units of ${module.code} count toward the programme and ${rest.mcs} as Unrestricted Electives`,
      short: module.code,
      detail: `${own.mcs}u programme + ${rest.mcs}u electives`,
      fulfilled: true,
    });
  }
  return rules;
};

export interface SpecialisationStatus {
  id: string;
  label: string;
  matched: string[];
  need: number;
  fulfilled: boolean;
}

export interface ElectiveCategoryStatus {
  id: string;
  label: string;
  matched: string[];
}

export interface ProgrammeElectivesStatus {
  totalUnits: number;
  targetUnits: number;
  /** Distinct codes tagged to the electives category that match a named category. */
  matchedCourses: string[];
  minCourses: number;
  constraints: ConstraintStatus[];
  categories: ElectiveCategoryStatus[];
  specialisations: SpecialisationStatus[];
}

/** Evaluates the named-elective-category Programme Electives requirement
 * (e.g. NUS Business Analytics, Business AI Systems). Distinct from
 * {@link computeBreadthDepth}: courses are pooled across named `categories`
 * rather than checked against a Focus Area / Industry Experience split, and
 * `specialisations` are informational progress tracks, not a hard gate. */
export const computeProgrammeElectives = (
  major: Major,
  semesters: StudentSemester[],
  waivedModules: WaivedModule[] = [],
): ProgrammeElectivesStatus | null => {
  const cfg = major.programmeElectives;
  if (!cfg) return null;

  const tagged = [...semesters.flatMap((s) => s.modules), ...waivedModules].filter(
    (m) => m.categoryId === cfg.categoryId,
  );
  const byCode = new Map<string, PlacedModule>();
  for (const m of tagged) if (!byCode.has(m.code)) byCode.set(m.code, m);
  const all = [...byCode.values()];

  const namedCodes = new Set(cfg.categories.flatMap((cat) => cat.courses));
  const matched = all.filter((m) => namedCodes.has(m.code));
  const matchedCourses = matched.map((m) => m.code);
  const totalUnits = all.reduce((n, m) => n + m.mcs, 0);
  const level4000Count = matched.filter((m) => courseLevel(m.code) >= 4000).length;

  const constraints: ConstraintStatus[] = [
    {
      id: 'course-count',
      label: `${cfg.minCourses} distinct elective courses`,
      short: 'Courses',
      detail: `${matched.length}/${cfg.minCourses}`,
      fulfilled: matched.length >= cfg.minCourses,
    },
  ];

  if (cfg.minLevel4000Courses) {
    constraints.push({
      id: 'level-4000',
      label: `≥ ${cfg.minLevel4000Courses} courses at level-4000+`,
      short: 'L4000+',
      detail: `${level4000Count}/${cfg.minLevel4000Courses}`,
      fulfilled: level4000Count >= cfg.minLevel4000Courses,
    });
  }

  for (const rule of cfg.minPrefixCourses ?? []) {
    const count = matched.filter((m) => m.code.startsWith(rule.prefix)).length;
    constraints.push({
      id: `prefix-${rule.prefix}`,
      label: `≥ ${rule.minCourses} ${rule.prefix}-coded courses`,
      short: `${rule.prefix} ≥${rule.minCourses}`,
      detail: `${count}/${rule.minCourses}`,
      fulfilled: count >= rule.minCourses,
    });
  }

  constraints.push({
    id: 'total',
    label: `${cfg.totalUnits} units total`,
    short: 'Total',
    detail: `${totalUnits}/${cfg.totalUnits}u`,
    fulfilled: totalUnits >= cfg.totalUnits,
  });

  const categories: ElectiveCategoryStatus[] = cfg.categories.map((cat) => ({
    id: cat.id,
    label: cat.label,
    matched: cat.courses.filter((code) => byCode.has(code)),
  }));

  const specialisations: SpecialisationStatus[] = (cfg.specialisations ?? []).map((s) => {
    const specMatched = s.courses.filter((code) => byCode.has(code));
    const need = s.minCourses ?? s.courses.length;
    return { id: s.id, label: s.label, matched: specMatched, need, fulfilled: specMatched.length >= need };
  });

  return { totalUnits, targetUnits: cfg.totalUnits, matchedCourses, minCourses: cfg.minCourses, constraints, categories, specialisations };
};

export interface Stats {
  totalMc: number;
  byCategory: Record<string, number>;
}

export const computeStats = (
  major: Major,
  semesters: StudentSemester[],
  _waivedModules: WaivedModule[] = [],
): Stats => {
  const byCategory: Record<string, number> = {};
  let totalMc = 0;
  for (const sem of semesters) {
    for (const mod of sem.modules) {
      totalMc += mod.mcs;
      for (const { categoryId, mcs } of creditSplit(major, mod)) byCategory[categoryId] = (byCategory[categoryId] ?? 0) + mcs;
    }
  }
  return { totalMc, byCategory };
};

export const getCompletedCodesUpTo = (semesters: StudentSemester[], year: number, sem: number): string[] =>
  semesters
    .filter((s) => s.year < year || (s.year === year && s.sem < sem))
    .flatMap((s) => s.modules.map((m) => m.code));
