Once the plugin is enabled, select **Host Management** in the sidebar to view CPU, GPU, memory, and disk status for the host running DeepSeek Harness.

The page updates about every five seconds while open. Select **Refresh** to update it manually. Live GPU usage depends on what the operating system and driver report.

Models can call `get_device_status` to query the connectivity and live CPU, GPU, memory, and disk metrics of verified devices by name.
