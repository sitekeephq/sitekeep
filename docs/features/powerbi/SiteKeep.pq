// SiteKeep Data Connector — Power Query (M) template for Power BI / Excel.
// 1. Change ServerUrl. 2. Paste into Home → New Source → Blank Query → Advanced Editor.
// 3. When asked for credentials choose "Basic": user name anything, password = your SiteKeep API key.
let
    ServerUrl = "https://sitekeep.example.com",
    Feed = OData.Feed(ServerUrl & "/api/v1/odata", null, [Implementation = "2.0", ODataVersion = 4]),
    Projects = Feed{[Name = "Projects", Signature = "table"]}[Data],
    Documents = Feed{[Name = "Documents", Signature = "table"]}[Data],
    Issues = Feed{[Name = "Issues", Signature = "table"]}[Data],
    IssuesTyped = Table.TransformColumnTypes(Issues, {{"DueDate", type date}, {"CreatedAt", type datetimezone}, {"UpdatedAt", type datetimezone}}),
    DocumentsTyped = Table.TransformColumnTypes(Documents, {{"UploadedAt", type datetimezone}, {"SizeBytes", Int64.Type}}),
    Result = [Projects = Projects, Documents = DocumentsTyped, Issues = IssuesTyped]
in
    Result
