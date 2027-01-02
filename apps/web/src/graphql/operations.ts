import motorcyclesListSource from "./operations.graphql?raw";
import {
  type CreateMotorcycleMutation,
  type CreateMotorcycleMutationVariables,
  type MotorcycleQuery,
  type MotorcycleQueryVariables,
  type MotorcyclesListQuery,
  type MotorcyclesListQueryVariables,
} from "./generated";
import type { TypedOperation } from "./client";

export const MotorcyclesListOperation: TypedOperation<
  MotorcyclesListQuery,
  MotorcyclesListQueryVariables
> = {
  kind: "query",
  operationName: "MotorcyclesList",
  source: motorcyclesListSource,
};

export const MotorcycleOperation: TypedOperation<
  MotorcycleQuery,
  MotorcycleQueryVariables
> = {
  kind: "query",
  operationName: "Motorcycle",
  source: motorcyclesListSource,
};

export const CreateMotorcycleOperation: TypedOperation<
  CreateMotorcycleMutation,
  CreateMotorcycleMutationVariables
> = {
  kind: "mutation",
  operationName: "CreateMotorcycle",
  source: motorcyclesListSource,
};
