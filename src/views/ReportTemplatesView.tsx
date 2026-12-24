import React, { useCallback, useEffect, useState } from 'react';
import { apiClient, ApiError } from '../lib/api-client';
import { ApiReportTemplate, CurrentIdentity, hasPermission } from '../types/api';
import { PrimaryNavRoute, ToastMessage, type LlmProviderConfig } from '../types/sentinelforge';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { TemplateLibraryPanel } from '../components/reports/TemplateLibraryPanel';

export interface ReportTemplatesViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  providers: LlmProviderConfig[];
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

export const ReportTemplatesView: React.FC<ReportTemplatesViewProps> = ({
  identity,
  providers,
  onToast,
}) => {
  const canExport = hasPermission(identity, 'projects:read');
  const [templates, setTemplates] = useState<ApiReportTemplate[]>([]);
  const [loading, setLoading] = useState(true);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ data: ApiReportTemplate[] }>('/api/v1/report-templates');
      setTemplates(res.data || []);
    } catch (err) {
      onToast({
        title: '加载模板库失败',
        message: err instanceof ApiError ? err.message : '无法读取报告模板列表',
        variant: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  return (
    <SystemPageContainer refreshing={loading}>
      <PageHeader
        breadcrumb={[{ label: '能力编排' }, { label: '报告模板' }]}
        title="报告模板配置"
      />
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden min-h-[620px] flex flex-col">
        <TemplateLibraryPanel
          templates={templates}
          loading={loading}
          canExport={canExport}
          providers={providers}
          onTemplatesChange={setTemplates}
          onToast={onToast}
        />
      </div>
    </SystemPageContainer>
  );
};
