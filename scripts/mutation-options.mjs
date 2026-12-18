import { defineMutator } from "@mizchi/mutator";

// Check that explicit options win, including zero for thresholds and limits.
export default defineMutator({
  name: "OptionDefault",
  visit(node, ctx) {
    if (node.type !== "LogicalExpression" || node.operator !== "??") return;
    const { left, right } = node;
    if (left.type !== "MemberExpression" || left.object.type !== "Identifier" || left.object.name !== "options") return;
    return [{ replacement: ctx.text(right) }, { replacement: `(${ctx.text(left)} || ${ctx.text(right)})` }];
  },
});
