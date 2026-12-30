/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> =
  | T
  | {
      [P in keyof T]?: P extends " $fragmentName" | "__typename" ? T[P] : never;
    };
export type CreateMotorcycleInput = {
  name: string;
  vin?: string | null | undefined;
};

export type MotorcyclesListQueryVariables = Exact<{
  cursor?: string | null | undefined;
  limit?: number | null | undefined;
}>;

export type MotorcyclesListQuery = {
  motorcyclesList: Array<{ id: string; name: string; cursor: string }>;
};

export type MotorcycleQueryVariables = Exact<{
  id: string | number;
}>;

export type MotorcycleQuery = {
  motorcycle: { id: string; name: string } | null;
};

export type CreateMotorcycleMutationVariables = Exact<{
  input: CreateMotorcycleInput;
}>;

export type CreateMotorcycleMutation = {
  createMotorcycle: { id: string; name: string };
};
