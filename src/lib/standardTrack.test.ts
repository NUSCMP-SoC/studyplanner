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
import { applyNocAdjustment, autoCategoryId, computeRequirements, defaultPlanToSemesters, type PlanTemplate } from './studyPlan';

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
