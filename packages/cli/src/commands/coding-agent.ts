import {
  BadParameter,
  BuildImageError,
  buildImage,
} from "@orq-ai/evaluatorq/cli";

import { guarded } from "./failure.js";

export function runCodingAgentBuildImage(options: {
  tag?: string;
  binary?: string;
  context?: string;
  buildArg?: string[];
}): Promise<void> {
  return guarded(async () => {
    try {
      return await buildImage({
        tag: options.tag,
        binary: options.binary,
        context: options.context ?? null,
        buildArgs: options.buildArg,
      });
    } catch (error) {
      if (error instanceof BuildImageError)
        throw new BadParameter(error.message, "'--binary'");
      throw error;
    }
  });
}
