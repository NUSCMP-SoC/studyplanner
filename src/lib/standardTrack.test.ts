import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { decodeCompactPlan, encodeCompactPlan } from '@shared/share';
import { getTrack, listsMajor, majorIdInTrack, majorsInTrack } from '@shared/track';
import { getNusModsTimetableUrl } from '@shared/nusmods';
import type { Major } from '@shared/types';
import { ExploreGallery } from '../components/ExploreGallery';
import { PathwayPicker } from '../components/PathwayPicker';
import { SettingsSidebar } from '../components/SettingsSidebar';
import { loadMajors, loadMinors, loadSecondMajors } from '../hooks/useStudyPlan';
import { buildNocPreviews, pathwaysForTrack } from './gallery';
import { DOUBLE_DEGREES, programmeRestriction } from './programmes';
import { allocateRequirements } from './requirementAllocation';
import {
  applyNocAdjustment, autoCategoryId, computeBreadthDepth, computeDegreeRules, computeRequirements, computeStats,
  defaultPlanToSemesters, type PlanTemplate,
} from './studyPlan';

const majors = loadMajors();
const standard = majorsInTrack(majors, 'standard');
const cs = standard.find((major) => major.id === 'computer-science-standard')!;
const target = (major: Major, id: string) => major.categories.find((category) => category.id === id)?.mcTarget;
const place = (codes: string[]) => [{ year: 1, sem: 1, modules: codes.map((code) => ({ code, name: code, mcs: 4, categoryId: 'soc-common' })) }];
const status = (codes: string[], name: string) =>
  computeRequirements(cs, place(codes)).find((row) => row.name.startsWith(name))!;

describe('non-NUSC majors', () => {
  it('offers every NUSC major in the standard track', () => {
    expect(standard.map((major) => majorIdInTrack(major.id, 'nusc')).sort())
      .toEqual(majorsInTrack(majors, 'nusc').map((major) => major.id).sort());
    expect(standard).toHaveLength(5);
  });

  it.each(standard)('$id carries no NUS College rules, courses or wording', (major) => {
    expect(JSON.stringify(major)).not.toMatch(/NUS College|NUSC|nus-college|"N(TW|SW|GN|SS|HS|ST|EP)\d/);
    expect(major.requirements.some((row) => row.name.includes('Global Pathway'))).toBe(false);
  });

  // Totals from the AY2026/27 per-cohort pages at comp.nus.edu.sg/cug/per-cohort.
  it.each([
    ['computer-science', 40, 40], ['artificial-intelligence', 40, 40], ['business-ai-systems', 40, 40],
    ['business-analytics', 40, 40], ['information-security', 40, 36],
  ])('%s has the published common curriculum and elective targets', (id, common, electives) => {
    const major = standard.find((candidate) => candidate.id === `${id}-standard`)!;
    expect(target(major, 'soc-common')).toBe(common);
    expect(target(major, 'unrestricted-electives')).toBe(electives);
    expect(major.categories.reduce((sum, category) => sum + (category.mcTarget ?? 0), 0)).toBe(160);
  });

  it.each(standard)('$id sample plan fills every category and requirement', (major) => {
    const semesters = defaultPlanToSemesters(major);
    const modules = semesters.flatMap((semester) => semester.modules);
    expect(modules).toHaveLength(major.defaultPlan.length);
    expect(new Set(modules.map((module) => module.code)).size).toBe(modules.length);
    for (const category of major.categories) {
      const placed = modules.filter((module) => module.categoryId === category.id).reduce((sum, module) => sum + module.mcs, 0);
      expect([category.id, placed]).toEqual([category.id, category.mcTarget]);
    }
    expect(computeRequirements(major, semesters).filter((row) => !row.fulfilled)).toEqual([]);
  });

  it.each(standard.flatMap((major) => (['poly-accelerated', 'poly-balanced'] as PlanTemplate[]).map((template) => ({ major, template, id: major.id }))))(
    '$id $template plan leaves out 20 MC of electives only', ({ major, template }) => {
      const semesters = defaultPlanToSemesters(major, { template });
      const total = semesters.flatMap((semester) => semester.modules).reduce((sum, module) => sum + module.mcs, 0);
      expect(total).toBe(140);
      expect(computeRequirements(major, semesters).every((row) => row.fulfilled)).toBe(true);
      const last = semesters.find((semester) => semester.year === 4 && semester.sem === 2)!;
      expect(last.modules.length === 0).toBe(template === 'poly-accelerated');
    });

  it('books BT1101 once, as the Data Literacy pillar', () => {
    const ba = standard.find((major) => major.id === 'business-analytics-standard')!;
    expect(ba.requirements.filter((row) => row.fulfilledBy.includes('BT1101')).map((row) => row.categoryId)).toEqual(['soc-common']);
    expect(target(ba, 'ba-foundation')).toBe(48);
  });
});

describe('interdisciplinary and cross-disciplinary rule', () => {
  it('needs two ID courses and accepts one CD course', () => {
    const codes = ['IS1128', 'HSS1000', 'DAO2703'];
    expect(status(codes, 'Interdisciplinary').fulfilled).toBe(true);
    expect(status(codes, 'Third ID').fulfilled).toBe(true);
  });
  it('accepts three ID courses', () => {
    expect(status(['IS1128', 'HSS1000', 'DTK1234'], 'Third ID').fulfilled).toBe(true);
  });
  it('rejects a second CD course in place of an ID course', () => {
    expect(status(['IS1128', 'DAO2703', 'EL1101E'], 'Interdisciplinary').fulfilled).toBe(false);
  });
  it('does not count one ID course twice', () => {
    expect(status(['IS1128', 'HSS1000'], 'Third ID').fulfilled).toBe(false);
  });
});

describe('mode-aware behaviour', () => {
  it('keeps programme restrictions and double degrees for both tracks', () => {
    const minor = loadMinors().find((programme) => programme.id === 'computer-science')!;
    expect(programmeRestriction(minor, cs.id, null, [])).toBeTruthy();
    expect(listsMajor(DOUBLE_DEGREES.find((programme) => programme.id === 'cs-mathematics')!.primaryIds, cs.id)).toBe(true);
  });

  it('files general education under the common curriculum', () => {
    expect(['GEC1015', 'GES1035', 'GEN2001', 'IS1128', 'UTW1001A'].map((code) => autoCategoryId(cs, code)))
      .toEqual(Array(5).fill('soc-common'));
  });

  it('never applies NUSC waivers for NOC', () => {
    expect(applyNocAdjustment(cs, '1-year')).toBe(cs);
    expect(buildNocPreviews(majors, cs.id)).toEqual([]);
    expect(pathwaysForTrack('standard').map((info) => info.id)).toEqual(['sep', 'noc-3-month', 'noc-6-month', 'noc-1-year']);
    expect(JSON.stringify(pathwaysForTrack('standard'))).not.toMatch(/NUSC|MCE|Making Connections|Global Pathway/);
    const picker = renderToStaticMarkup(createElement(PathwayPicker, { track: 'standard', selected: ['noc-1-year'], onToggle: () => {} }));
    expect(picker).not.toMatch(/NUSC|MCE|GEx|SIIP/);
  });

  it('exports GEN courses to NUSMods but not elective placeholders', () => {
    expect(getNusModsTimetableUrl(2, ['GEN2006', 'UE1', 'UE10'])).toBe('https://nusmods.com/timetable/sem-2/share?GEN2006=');
  });

  it('keeps the track in share links', () => {
    const payload = { profile: { name: 'A', matricNumber: '', year: 'Year 1' }, plan: { majorId: cs.id, semesters: defaultPlanToSemesters(cs), waivedModules: [] } };
    expect(getTrack(decodeCompactPlan(encodeCompactPlan(payload, cs.moduleCatalog))!.plan.majorId)).toBe('standard');
  });

  it('shows only the current track in Explore and Settings', () => {
    const shared = {
      majors, majorId: cs.id, secondMajors: loadSecondMajors(), minors: loadMinors(), secondMajorId: null, minorIds: [],
      specialProgrammes: [], setSecondMajorId: () => {}, toggleMinorId: () => {}, togglePathway: () => {},
    };
    const explore = renderToStaticMarkup(createElement(ExploreGallery, { ...shared, semesters: [], waivedModules: [], onRequestSwitchMajor: () => {} }));
    expect(explore).toContain('The five School of Computing majors');
    expect(explore).not.toContain('(NUS College)');
    const settings = renderToStaticMarkup(createElement(SettingsSidebar, {
      ...shared, doubleDegreeId: null, setDoubleDegreeId: () => {}, nocDuration: null, studentName: '', setStudentName: () => {},
      matricNumber: '', setMatricNumber: () => {}, studentYear: 'Year 1', setStudentYear: () => {}, onSwitchMajor: () => {},
      onResetPlan: () => {}, activeSection: 'degrees', onSectionChange: () => {},
    }));
    expect(settings).toMatch(/aria-pressed="true"[^>]*>Non-NUSC</);
  });
});

describe('curriculum corrections, both tracks', () => {
  const byId = (id: string) => majors.find((major) => major.id === id)!;
  const sem = (year: number, term: number, modules: [string, number, string][]) =>
    ({ year, sem: term, modules: modules.map(([code, mcs, categoryId]) => ({ code, name: code, mcs, categoryId })) });
  const rule = (major: Major, semesters: ReturnType<typeof sem>[], id: string, apc = 0) =>
    computeDegreeRules(major, semesters, apc).find((row) => row.id === id);

  it.each(['computer-science-nusc', 'computer-science-standard'])('%s lists the published focus area primaries', (id) => {
    const area = (name: string) => byId(id).focusAreas!.find((focus) => focus.id === name)!.primaries;
    expect(area('computer-security')).toContain('CS4105');
    expect(area('parallel-computing')).toContain('CS4310');
    expect(area('software-engineering')).toContain('CS3227');
    expect(area('artificial-intelligence')).not.toContain('CS4263');
  });

  it.each(majors)('$id files the bridging course under electives', (major) => {
    expect(autoCategoryId(major, 'MA1301')).toBe('unrestricted-electives');
    expect((major.defaultWaivedModules ?? []).every((module) => module.categoryId === 'unrestricted-electives')).toBe(true);
  });

  it('accepts UTC2851 for Digital Literacy where the programme does', () => {
    expect(status(['UTC2851'], 'Programming Methodology').fulfilled).toBe(true);
    expect(autoCategoryId(cs, 'UTC2851')).toBe('soc-common');
    const accepts = standard.filter((major) => major.requirements.some((row) => row.fulfilledBy.includes('UTC2851')));
    expect(accepts.map((major) => major.id).sort())
      .toEqual(['business-ai-systems-standard', 'computer-science-standard', 'information-security-standard']);
  });

  it('caps level 5000 courses at 20% of programme units', () => {
    const codes = ['CS5230', 'CS5234', 'CS5236', 'CS5237', 'CS5238'];
    const plan = (count: number, category: string) => [sem(4, 1, codes.slice(0, count).map((code) => [code, 4, category]))];
    expect(rule(cs, plan(4, 'breadth-depth'), 'level-cap')).toMatchObject({ warn: false, detail: '16/16u max' });
    expect(rule(cs, plan(5, 'breadth-depth'), 'level-cap')).toMatchObject({ warn: true });
    expect(rule(cs, plan(5, 'unrestricted-electives'), 'level-cap')).toMatchObject({ warn: false, detail: '0/16u max' });
  });

  it('ties Highest Distinction to the dissertation', () => {
    expect(rule(cs, [], 'highest-distinction')).toMatchObject({ fulfilled: false, detail: 'needs CP4101' });
    expect(rule(cs, [], 'highest-distinction')!.warn).toBeFalsy();
    expect(rule(byId('business-analytics-standard'), [], 'highest-distinction')!.detail).toBe('needs BT4101');
    expect(rule(cs, [sem(4, 1, [['CP4101', 12, 'breadth-depth']])], 'highest-distinction')!.fulfilled).toBe(true);
  });

  it('checks when a dissertation can replace industry experience', () => {
    const id = 'dissertation-replaces-industry';
    const thesis = sem(4, 1, [['CP4101', 12, 'breadth-depth']]);
    expect(rule(cs, [sem(1, 1, [['X1000', 108, 'cs-foundation']]), thesis], id)).toMatchObject({ warn: true, detail: '108/112u before it' });
    expect(rule(cs, [sem(1, 1, [['X1000', 112, 'cs-foundation']]), thesis], id)).toMatchObject({ warn: false });
    expect(rule(cs, [sem(1, 1, [['X1000', 92, 'cs-foundation']]), thesis], id, 20)).toMatchObject({ warn: false });
    expect(rule(cs, [sem(3, 1, [['CP3880', 12, 'breadth-depth']]), thesis], id)).toBeUndefined();
    const infosec = byId('information-security-standard');
    expect(rule(infosec, [sem(3, 1, [['CP4101', 12, 'industry-experience']])], id)).toMatchObject({ warn: true });
    expect(rule(infosec, [sem(3, 2, [['CP4101', 12, 'industry-experience']])], id)).toMatchObject({ warn: false });
  });

  it.each(majors)('$id splits the 16-unit NOC internship 12 and 4', (major) => {
    const category = autoCategoryId(major, 'ETP3206L');
    const plan = [sem(3, 1, [['ETP3206L', major.moduleCatalog.ETP3206L.mcs, category]])];
    expect(category).not.toBe('unrestricted-electives');
    expect(computeStats(major, plan)).toEqual({ totalMc: 16, byCategory: { [category]: 12, 'unrestricted-electives': 4 } });
  });

  it('counts the other NOC courses as each department publishes', () => {
    expect(autoCategoryId(cs, 'ETP3202L')).toBe('unrestricted-electives');
    expect(autoCategoryId(cs, 'ETP3203L')).toBe('breadth-depth');
    const depth = (code: string) => computeBreadthDepth(cs, [sem(3, 1, [[code, 8, 'breadth-depth']])])!;
    expect(depth('ETP3203L')).toMatchObject({ totalUnits: 4, codingViolations: [] });
    expect(depth('ETP3202E')).toMatchObject({ totalUnits: 8, codingViolations: [] });
    expect(depth('ETP3202L').codingViolations).toEqual(['ETP3202L']);
    const ba = byId('business-analytics-standard');
    const noc = [sem(3, 1, [['ETP3202L', 8, autoCategoryId(ba, 'ETP3202L')], ['ETP3203L', 8, autoCategoryId(ba, 'ETP3203L')]])];
    expect(computeStats(ba, noc).byCategory).toEqual({ 'ba-foundation': 12, 'unrestricted-electives': 4 });
    const infosec = byId('information-security-standard');
    expect(computeRequirements(infosec, [sem(3, 1, [['ETP3202P', 8, 'security-requirements']])])
      .find((row) => row.name.includes('Capstone'))!.fulfilled).toBe(true);
  });

  it('counts the split units in requirement allocation', () => {
    const plan = [sem(3, 1, [['ETP3206L', 16, 'breadth-depth']])];
    const rows = allocateRequirements(cs, [], plan, []).programmes[0].rows;
    expect(rows.find((row) => row.name === 'Breadth & Depth (Focus Area) credits')!.have).toBe(12);
  });
});
