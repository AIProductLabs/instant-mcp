export declare const FORM_VARIABLES: {
  readonly api: string;
  readonly operations: string;
  readonly token: string;
  readonly name: string;
};

export declare const TOKEN_VARIABLE: string;

export declare const NAME_VARIABLE: string;

export type LaunchPlan =
  | {
      args: string[];
      env: Record<string, string | undefined>;
      problem?: undefined;
    }
  | { problem: string; args?: undefined; env?: undefined };

export declare function launchPlan(
  env: Record<string, string | undefined>,
): LaunchPlan;
