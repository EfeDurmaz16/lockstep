// Excerpt of getbrevo/brevo-csharp at 75d54c2f829c1f225db37b9c430ce2e971d5b6ca, MIT license.
// src/brevo_csharp/Client/Configuration.cs lines 19-24 and 207-220; closing braces added.
namespace brevo_csharp.Client
{
    /// <summary>
    /// Represents a set of configuration settings
    /// </summary>
    public class Configuration : IReadableConfiguration
    {
        #region Properties

        private ApiClient _apiClient = null;
        /// <summary>
        /// Gets an instance of an ApiClient for this configuration
        /// </summary>
        public virtual ApiClient ApiClient
        {
            get
            {
                if (_apiClient == null) _apiClient = CreateApiClient();
                return _apiClient;
            }
        }
    }
}
