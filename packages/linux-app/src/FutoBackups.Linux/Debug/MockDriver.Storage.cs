using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver
{
    private const string MockEndpoint = "https://s3.example.com";

    private static S3StorageDraft S3Draft(string endpoint) =>
        new(endpoint.Length == 0 ? MockEndpoint : endpoint, "us-east-1", "photos", "laptop", "AKIDEXAMPLE", "mock-secret");

    private static async Task UseS3Async(AppModel model, string endpoint) => model.LastError = await model.UseS3StorageAsync(S3Draft(endpoint));

    private static void FillS3(S3StorageFormViewModel form, string endpoint)
    {
        var draft = S3Draft(endpoint);
        form.Endpoint = draft.Endpoint;
        form.Region = draft.Region;
        form.Bucket = draft.Bucket;
        form.Prefix = draft.Prefix;
        form.AccessKeyId = draft.AccessKeyId;
        form.SecretAccessKey = draft.SecretAccessKey;
    }

    private static void FillS3Rows(Gtk.Widget dialog, string endpoint)
    {
        var draft = S3Draft(endpoint);
        (string Name, string Value)[] fields =
        [
            (S3StorageForm.EndpointRow, draft.Endpoint),
            (S3StorageForm.RegionRow, draft.Region),
            (S3StorageForm.BucketRow, draft.Bucket),
            (S3StorageForm.FolderRow, draft.Prefix),
            (S3StorageForm.AccessKeyRow, draft.AccessKeyId),
            (S3StorageForm.SecretRow, draft.SecretAccessKey ?? string.Empty),
        ];
        foreach (var (name, value) in fields)
        {
            if (Find<Adw.EntryRow>(dialog, row => row.GetName() == name) is { } row)
            {
                row.SetText(value);
            }
        }
    }
}
