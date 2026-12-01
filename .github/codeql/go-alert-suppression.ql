/**
 * @name Alert suppression
 * @description Generates information about alert suppressions.
 * @kind alert-suppression
 * @id go/alert-suppression
 *
 * Vendored from github/codeql (go/ql/src/AlertSuppression.ql, MIT) so the
 * advanced-setup workflow honors the same `// codeql[query-id]` comments as
 * scripts/codeql-go.sh. The default code-scanning suite does not include it.
 * Source: https://github.com/github/codeql/blob/main/go/ql/src/AlertSuppression.ql
 */

private import codeql.util.suppression.AlertSuppression as AS
private import semmle.go.Comments as G

class SingleLineComment extends G::Comment {
  SingleLineComment() {
    // suppression comments must be single-line
    not this.getText().matches("%\n%")
  }
}

import AS::Make<G::Locatable, SingleLineComment>
