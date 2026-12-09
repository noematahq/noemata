import { importExtensionRule } from './rules/import_extension.ts';
import { filenameFormatRule } from './rules/filename_format.ts';
import { noRelativeCrossPackageImportsRule } from './rules/no_relative_cross_package_imports.ts';
import { noRawNulByteRule } from './rules/no_raw_nul_byte.ts';
import { noLucideIconLiteralNameRule } from './rules/no_lucide_icon_literal_name.ts';
import { noErrorFieldRedeclarationRule } from './rules/no_error_field_redeclaration.ts';
import { cachedQueryBuilderRule } from './rules/cached_query_builder.ts';
import { rawChildKindRule } from './rules/raw_child_kind.ts';
import { noObjectLiteralAccessorRule } from './rules/no_object_literal_accessor.ts';
import { noAssignedFunctionLiteralRule } from './rules/no_assigned_function_literal.ts';

/**
 * @noemata/eslint-plugin
 *
 * Custom ESLint rules for the Noemata project.
 */
const noemata_plugin = {
  meta: {
    name: '@noemata/eslint-plugin',
    version: '1.0.0',
  },
  rules: {
    'import-extension': importExtensionRule,
    'filename-format': filenameFormatRule,
    'no-relative-cross-package-imports': noRelativeCrossPackageImportsRule,
    'no-raw-nul-byte': noRawNulByteRule,
    'no-lucide-icon-literal-name': noLucideIconLiteralNameRule,
    'no-error-field-redeclaration': noErrorFieldRedeclarationRule,
    'cached-query-builder': cachedQueryBuilderRule,
    'raw-child-kind': rawChildKindRule,
    'no-object-literal-accessor': noObjectLiteralAccessorRule,
    'no-assigned-function-literal': noAssignedFunctionLiteralRule,
  },
};

export default noemata_plugin;
