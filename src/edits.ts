import { updateProperties } from "./metadata.js";

/** How each edit tool turns the current note text into the next one. */
export const EDIT_BUILDERS: Record<
  string,
  (current: string, args: any) => string
> = {
  write_note_tool: (_current, args) => args.content,
  append_to_note_tool: (current, args) => current + "\n" + args.content,
  patch_note_text_tool: (current, args) => {
    if (current.split(args.find).length !== 2)
      throw Error("Expected exactly one matching passage");
    return current.replace(args.find, () => args.replace);
  },
  update_note_properties_tool: (current, args) =>
    updateProperties(current, args.set, args.remove),
};
