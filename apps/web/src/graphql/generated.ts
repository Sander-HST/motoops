export type ViewerQuery = {
  viewer: {
    id: string;
    email: string;
  };
};

export type ViewerQueryVariables = Record<string, never>;

export type TypedOperation<TResult, TVariables> = {
  operationName: string;
  source: string;
  __result?: TResult;
  __variables?: TVariables;
};

export const ViewerDocument: TypedOperation<ViewerQuery, ViewerQueryVariables> =
  {
    operationName: "Viewer",
    source: `query Viewer {
  viewer {
    id
    email
  }
}`,
  };
