import fs from 'fs';
import path from 'path';

function getAllFiles(dir, exts, fileList = []) {
  if (!fs.existsSync(dir)) return fileList;
  const files = fs.readdirSync(dir);
  for (const file of files) {
    if (file === 'node_modules' || file === 'dist' || file === '.git') continue;
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      getAllFiles(filePath, exts, fileList);
    } else if (exts.some(ext => file.endsWith(ext))) {
      fileList.push(filePath);
    }
  }
  return fileList;
}

const jsFiles = getAllFiles('src', ['.js', '.jsx']);
const funcFiles = getAllFiles('functions', ['.js']);
const allSrcFiles = [...jsFiles, ...funcFiles];
console.log('Auditing', allSrcFiles.length, 'JavaScript/JSX files...');

let issuesCount = 0;

allSrcFiles.forEach(file => {
  const content = fs.readFileSync(file, 'utf8');
  // Check relative imports
  const importRegex = /import\s+(?:(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)\s+from\s+)?['"]([^'"]+)['"]/g;
  let match;
  while ((match = importRegex.exec(content)) !== null) {
    const importPath = match[1];
    if (importPath.startsWith('.')) {
      const resolvedDir = path.dirname(file);
      const targetPath = path.resolve(resolvedDir, importPath);
      const candidates = [
        targetPath,
        targetPath + '.js',
        targetPath + '.jsx',
        path.join(targetPath, 'index.js'),
        path.join(targetPath, 'index.jsx')
      ];
      if (!candidates.some(c => fs.existsSync(c))) {
        console.error(`[BROKEN IMPORT] ${file} -> "${importPath}"`);
        issuesCount++;
      }
    }
  }
});

// Audit SQL files for SECURITY DEFINER without search_path
const sqlFiles = getAllFiles('supabase', ['.sql']);
console.log('Auditing', sqlFiles.length, 'SQL files...');

sqlFiles.forEach(file => {
  const content = fs.readFileSync(file, 'utf8');
  const funcRegex = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([^\(]+)\([^)]*\)([\s\S]*?)(?=(?:CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION|$))/gi;
  let match;
  while ((match = funcRegex.exec(content)) !== null) {
    const funcName = match[1].trim();
    const funcDef = match[2];
    if (funcDef.toUpperCase().includes('SECURITY DEFINER') && !funcDef.toUpperCase().includes('SEARCH_PATH')) {
      console.error(`[INSECURE SQL FUNCTION] ${file} -> ${funcName} is SECURITY DEFINER but missing search_path`);
      issuesCount++;
    }
  }
});

console.log('\nAudit complete. Total issues found:', issuesCount);
if (issuesCount === 0) {
  console.log('✅ ALL IMPORTS AND SECURITY DEFINER CHECKS CLEAN!');
} else {
  process.exit(1);
}
