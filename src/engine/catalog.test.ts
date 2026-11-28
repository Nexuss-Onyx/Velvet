import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCatalogFromPaths,
  buildLfsMediaUrl,
  formatSubjectTitle,
  getSeedCatalog,
  isValidLibraryPath,
  parseGradeNumber,
} from './catalog';

test('parseGradeNumber sorts Grade 1 through Grade 12 numerically', () => {
  assert.equal(parseGradeNumber('Grade 1'), 1);
  assert.equal(parseGradeNumber('Grade 2'), 2);
  assert.equal(parseGradeNumber('Grade 10'), 10);
  assert.equal(parseGradeNumber('Grade 12'), 12);
});

test('isValidLibraryPath allows valid Source/System PDFs and blocks traversal', () => {
  assert.equal(isValidLibraryPath('Source/System/Grade 1/English.pdf'), true);
  assert.equal(
    isValidLibraryPath('Source/System/Grade 10/Health and Physical Education.pdf'),
    true
  );
  assert.equal(isValidLibraryPath('Source/System/../secret.pdf'), false);
  assert.equal(isValidLibraryPath('Source/System/Grade 1/English.txt'), false);
  assert.equal(isValidLibraryPath('/etc/passwd'), false);
  assert.equal(isValidLibraryPath('Source/System/Grade 1/sub/English.pdf'), false);
});

test('buildLfsMediaUrl encodes spaces safely', () => {
  assert.equal(
    buildLfsMediaUrl('Source/System/Grade 1/Environmental Science.pdf'),
    'https://media.githubusercontent.com/media/ethcocoders/Digital-Library/main/Source/System/Grade%201/Environmental%20Science.pdf'
  );
});

test('buildCatalogFromPaths sorts grades numerically and strips .pdf from titles', () => {
  const catalog = buildCatalogFromPaths([
    'Source/System/Grade 10/Physics.pdf',
    'Source/System/Grade 2/Mathematics.pdf',
    'Source/System/Grade 1/English.pdf',
    'Source/System/Grade 1/Amharic.pdf',
  ]);
  assert.deepEqual(
    catalog.map((g) => g.grade),
    ['Grade 1', 'Grade 2', 'Grade 10']
  );
  assert.deepEqual(
    catalog[0].subjects.map((s) => s.title),
    ['Amharic', 'English']
  );
  assert.equal(formatSubjectTitle('Performing and Visual Arts.pdf'), 'Performing and Visual Arts');
});

test('getSeedCatalog returns all 12 grades with 94 subjects total', () => {
  const seed = getSeedCatalog();
  assert.equal(seed.length, 12);
  assert.equal(seed[0].grade, 'Grade 1');
  assert.equal(seed[11].grade, 'Grade 12');
  const total = seed.reduce((sum, g) => sum + g.subjects.length, 0);
  assert.equal(total, 94);
});
