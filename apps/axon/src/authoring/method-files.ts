import { isMethodOnlyPackage, type SkillFileInput } from '../contracts/skills.js';
import { RequestError } from '../contracts/errors.js';
import { packageContent } from '../skills/package.js';

/** R3A edits methods, references and text templates. Other packages remain manually editable. */
export function methodFiles(files: SkillFileInput[], requirements: Record<string, string>) {
  const parsed = packageContent(files, requirements);
  if (!isMethodOnlyPackage(parsed.content.files, requirements)) {
    throw new RequestError('AUTHORING_METHOD_ONLY', '本轮对话仅维护方法、文本参考和文本模板；含脚本、二进制或安装配置的包请使用手动编辑。', 409);
  }
  if (!parsed.validation.valid) throw new RequestError('SKILL_INVALID', parsed.validation.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join(' '));
  return parsed;
}
