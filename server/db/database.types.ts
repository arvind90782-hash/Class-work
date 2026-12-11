export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      audit_logs: {
        Row: {
          action: string
          actor_id: string
          class_id: string
          created_at: string
          entity_id: string | null
          entity_type: string
          id: string
          new_value: Json | null
          note: string | null
          old_value: Json | null
          previous_value: Json | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id: string
          class_id: string
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          new_value?: Json | null
          note?: string | null
          old_value?: Json | null
          previous_value?: Json | null
        }
        Update: {
          action?: string
          actor_id?: string
          class_id?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          new_value?: Json | null
          note?: string | null
          old_value?: Json | null
          previous_value?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_class_id_fkey"
            columns: ["class_id"]
            isOneToOne: false
            referencedRelation: "classes"
            referencedColumns: ["id"]
          },
        ]
      }
      class_document_pages: {
        Row: {
          created_at: string
          document_id: string
          file_size: number
          id: string
          mime_type: string
          page_number: number
          rotation: number
          storage_path: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_id: string
          file_size: number
          id?: string
          mime_type: string
          page_number: number
          rotation?: number
          storage_path: string
        }
        Update: {
          created_at?: string
          document_id?: string
          file_size?: number
          id?: string
          mime_type?: string
          page_number?: number
          rotation?: number
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "class_document_pages_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "class_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      class_documents: {
        Row: {
          category: string
          class_id: string
          created_at: string
          id: string
          notes: string | null
          title: string
          uploaded_by: string
        }
        ComputedFields: never
        Insert: {
          category: string
          class_id: string
          created_at?: string
          id?: string
          notes?: string | null
          title: string
          uploaded_by: string
        }
        Update: {
          category?: string
          class_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          title?: string
          uploaded_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "class_documents_class_id_fkey"
            columns: ["class_id"]
            isOneToOne: false
            referencedRelation: "classes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "class_documents_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
        ]
      }
      classes: {
        Row: {
          academic_year: string
          created_at: string
          description: string | null
          id: string
          invite_code: string
          invite_code_hash: string
          name: string
          settings: NonNullable<Json>
          timezone: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          academic_year?: string
          created_at?: string
          description?: string | null
          id?: string
          invite_code?: string
          invite_code_hash?: string
          name: string
          settings?: NonNullable<Json>
          timezone?: string
          updated_at?: string
        }
        Update: {
          academic_year?: string
          created_at?: string
          description?: string | null
          id?: string
          invite_code?: string
          invite_code_hash?: string
          name?: string
          settings?: NonNullable<Json>
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      daily_pdf_archives: {
        Row: {
          academic_date: string | null
          class_id: string
          created_at: string
          file_size_bytes: number
          generated_by: string
          generation_warnings: NonNullable<Json>
          id: string
          missing_pages_count: number
          page_count: number
          pdf_type: string
          published_at: string
          published_by: string
          status: string
          storage_bucket: string
          storage_path: string
          subject_id: string | null
          task_count: number
          title: string
          version: number
          version_number: number
        }
        ComputedFields: never
        Insert: {
          academic_date?: string | null
          class_id: string
          created_at?: string
          file_size_bytes?: number
          generated_by: string
          generation_warnings?: NonNullable<Json>
          id?: string
          missing_pages_count?: number
          page_count?: number
          pdf_type?: string
          published_at?: string
          published_by: string
          status?: string
          storage_bucket?: string
          storage_path: string
          subject_id?: string | null
          task_count?: number
          title: string
          version: number
          version_number?: number
        }
        Update: {
          academic_date?: string | null
          class_id?: string
          created_at?: string
          file_size_bytes?: number
          generated_by?: string
          generation_warnings?: NonNullable<Json>
          id?: string
          missing_pages_count?: number
          page_count?: number
          pdf_type?: string
          published_at?: string
          published_by?: string
          status?: string
          storage_bucket?: string
          storage_path?: string
          subject_id?: string | null
          task_count?: number
          title?: string
          version?: number
          version_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "daily_pdf_archives_class_id_fkey"
            columns: ["class_id"]
            isOneToOne: false
            referencedRelation: "classes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_pdf_archives_generated_by_fkey"
            columns: ["generated_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_pdf_archives_published_by_fkey"
            columns: ["published_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_pdf_archives_subject_id_fkey"
            columns: ["subject_id"]
            isOneToOne: false
            referencedRelation: "subjects"
            referencedColumns: ["id"]
          },
        ]
      }
      notebook_page_selections: {
        Row: {
          id: string
          include_in_compilation: boolean
          note: string | null
          page_number: number
          rotation_override: number
          selected_at: string | null
          selected_by: string | null
          selected_submission_page_id: string | null
          slot_number: number
          slot_status: string
          status: string
          submission_page_id: string | null
          task_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          include_in_compilation?: boolean
          note?: string | null
          page_number: number
          rotation_override?: number
          selected_at?: string | null
          selected_by?: string | null
          selected_submission_page_id?: string | null
          slot_number?: number
          slot_status?: string
          status?: string
          submission_page_id?: string | null
          task_id: string
          updated_at?: string
        }
        Update: {
          id?: string
          include_in_compilation?: boolean
          note?: string | null
          page_number?: number
          rotation_override?: number
          selected_at?: string | null
          selected_by?: string | null
          selected_submission_page_id?: string | null
          slot_number?: number
          slot_status?: string
          status?: string
          submission_page_id?: string | null
          task_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notebook_page_selections_selected_by_fkey"
            columns: ["selected_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notebook_page_selections_selected_submission_page_id_fkey"
            columns: ["selected_submission_page_id"]
            isOneToOne: false
            referencedRelation: "submission_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notebook_page_selections_submission_page_id_fkey"
            columns: ["submission_page_id"]
            isOneToOne: false
            referencedRelation: "submission_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notebook_page_selections_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      page_version_history: {
        Row: {
          action_type: string
          changed_at: string
          changed_by: string
          created_at: string
          id: string
          new_rotation: number
          new_submission_page_id: string | null
          previous_rotation: number
          previous_submission_page_id: string | null
          reason: string | null
          selection_id: string
          slot_number: number
          task_id: string
        }
        ComputedFields: never
        Insert: {
          action_type?: string
          changed_at?: string
          changed_by: string
          created_at?: string
          id?: string
          new_rotation?: number
          new_submission_page_id?: string | null
          previous_rotation?: number
          previous_submission_page_id?: string | null
          reason?: string | null
          selection_id: string
          slot_number: number
          task_id: string
        }
        Update: {
          action_type?: string
          changed_at?: string
          changed_by?: string
          created_at?: string
          id?: string
          new_rotation?: number
          new_submission_page_id?: string | null
          previous_rotation?: number
          previous_submission_page_id?: string | null
          reason?: string | null
          selection_id?: string
          slot_number?: number
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "page_version_history_changed_by_fkey"
            columns: ["changed_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_version_history_new_submission_page_id_fkey"
            columns: ["new_submission_page_id"]
            isOneToOne: false
            referencedRelation: "submission_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_version_history_previous_submission_page_id_fkey"
            columns: ["previous_submission_page_id"]
            isOneToOne: false
            referencedRelation: "submission_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_version_history_selection_id_fkey"
            columns: ["selection_id"]
            isOneToOne: false
            referencedRelation: "notebook_page_selections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "page_version_history_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      reports: {
        Row: {
          created_at: string
          details: string
          id: string
          owner_note: string | null
          reason: string
          reason_category: string
          reported_by: string
          reporter_id: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          submission_id: string
          submission_page_id: string | null
          task_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          details?: string
          id?: string
          owner_note?: string | null
          reason: string
          reason_category?: string
          reported_by: string
          reporter_id: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submission_id: string
          submission_page_id?: string | null
          task_id: string
        }
        Update: {
          created_at?: string
          details?: string
          id?: string
          owner_note?: string | null
          reason?: string
          reason_category?: string
          reported_by?: string
          reporter_id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submission_id?: string
          submission_page_id?: string | null
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reports_reported_by_fkey"
            columns: ["reported_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "submissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_submission_page_id_fkey"
            columns: ["submission_page_id"]
            isOneToOne: false
            referencedRelation: "submission_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      students: {
        Row: {
          auth_user_id: string | null
          class_id: string | null
          contact: string | null
          created_at: string
          display_name: string
          email: string | null
          firebase_uid: string | null
          id: string
          is_owner: boolean
          profile_photo_path: string | null
          role: string
          roll_number: string
          status: Database["public"]["Enums"]["student_status"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          auth_user_id?: string | null
          class_id?: string | null
          contact?: string | null
          created_at?: string
          display_name: string
          email?: string | null
          firebase_uid?: string | null
          id?: string
          is_owner?: boolean
          profile_photo_path?: string | null
          role?: string
          roll_number: string
          status?: Database["public"]["Enums"]["student_status"]
          updated_at?: string
        }
        Update: {
          auth_user_id?: string | null
          class_id?: string | null
          contact?: string | null
          created_at?: string
          display_name?: string
          email?: string | null
          firebase_uid?: string | null
          id?: string
          is_owner?: boolean
          profile_photo_path?: string | null
          role?: string
          roll_number?: string
          status?: Database["public"]["Enums"]["student_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "students_class_id_fkey"
            columns: ["class_id"]
            isOneToOne: false
            referencedRelation: "classes"
            referencedColumns: ["id"]
          },
        ]
      }
      subjects: {
        Row: {
          class_id: string
          code: string
          created_at: string
          id: string
          is_active: boolean
          name: string
          short_name: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          class_id: string
          code: string
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          short_name: string
          sort_order?: number
        }
        Update: {
          class_id?: string
          code?: string
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          short_name?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "subjects_class_id_fkey"
            columns: ["class_id"]
            isOneToOne: false
            referencedRelation: "classes"
            referencedColumns: ["id"]
          },
        ]
      }
      submission_pages: {
        Row: {
          created_at: string
          file_size: number
          file_size_bytes: number
          height: number
          id: string
          mime_type: string
          original_filename: string
          page_number: number
          rotation: number
          storage_bucket: string
          storage_path: string
          submission_id: string
          width: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          file_size?: number
          file_size_bytes?: number
          height?: number
          id?: string
          mime_type?: string
          original_filename: string
          page_number?: number
          rotation?: number
          storage_bucket?: string
          storage_path: string
          submission_id: string
          width?: number
        }
        Update: {
          created_at?: string
          file_size?: number
          file_size_bytes?: number
          height?: number
          id?: string
          mime_type?: string
          original_filename?: string
          page_number?: number
          rotation?: number
          storage_bucket?: string
          storage_path?: string
          submission_id?: string
          width?: number
        }
        Relationships: [
          {
            foreignKeyName: "submission_pages_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "submissions"
            referencedColumns: ["id"]
          },
        ]
      }
      submissions: {
        Row: {
          academic_date: string
          confirmation_checked: boolean
          contributor_id: string
          hidden_reason: string | null
          id: string
          is_hidden: boolean
          notes: string | null
          submitted_at: string
          task_id: string
          uploaded_at: string
        }
        ComputedFields: never
        Insert: {
          academic_date?: string
          confirmation_checked?: boolean
          contributor_id: string
          hidden_reason?: string | null
          id?: string
          is_hidden?: boolean
          notes?: string | null
          submitted_at?: string
          task_id: string
          uploaded_at?: string
        }
        Update: {
          academic_date?: string
          confirmation_checked?: boolean
          contributor_id?: string
          hidden_reason?: string | null
          id?: string
          is_hidden?: boolean
          notes?: string | null
          submitted_at?: string
          task_id?: string
          uploaded_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "submissions_contributor_id_fkey"
            columns: ["contributor_id"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "submissions_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          academic_date: string
          chapter: string | null
          class_id: string
          created_at: string
          created_by: string
          exercise: string | null
          expected_page_count: number
          finalised_at: string | null
          finalised_by: string | null
          id: string
          instructions: string | null
          merged_into: string | null
          merged_into_task_id: string | null
          page_details: string | null
          page_numbers: string | null
          question_numbers: string | null
          status: string
          subject_id: string
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          academic_date: string
          chapter?: string | null
          class_id: string
          created_at?: string
          created_by: string
          exercise?: string | null
          expected_page_count?: number
          finalised_at?: string | null
          finalised_by?: string | null
          id?: string
          instructions?: string | null
          merged_into?: string | null
          merged_into_task_id?: string | null
          page_details?: string | null
          page_numbers?: string | null
          question_numbers?: string | null
          status?: string
          subject_id: string
          title: string
          updated_at?: string
        }
        Update: {
          academic_date?: string
          chapter?: string | null
          class_id?: string
          created_at?: string
          created_by?: string
          exercise?: string | null
          expected_page_count?: number
          finalised_at?: string | null
          finalised_by?: string | null
          id?: string
          instructions?: string | null
          merged_into?: string | null
          merged_into_task_id?: string | null
          page_details?: string | null
          page_numbers?: string | null
          question_numbers?: string | null
          status?: string
          subject_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_class_id_fkey"
            columns: ["class_id"]
            isOneToOne: false
            referencedRelation: "classes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_finalised_by_fkey"
            columns: ["finalised_by"]
            isOneToOne: false
            referencedRelation: "students"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_merged_into_fkey"
            columns: ["merged_into"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_merged_into_task_id_fkey"
            columns: ["merged_into_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_subject_id_fkey"
            columns: ["subject_id"]
            isOneToOne: false
            referencedRelation: "subjects"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admin_approve_submission: {
        Args: { p_actor_id: string; p_submission_id: string }
        Returns: Json
      }
      admin_permanently_delete_task: {
        Args: { p_actor_id: string; p_reason?: string; p_task_id: string }
        Returns: Json
      }
      current_student_record: {
        Args: Record<PropertyKey, never>
        Returns: {
          auth_user_id: string | null
          class_id: string | null
          contact: string | null
          created_at: string
          display_name: string
          email: string | null
          firebase_uid: string | null
          id: string
          is_owner: boolean
          profile_photo_path: string | null
          role: string
          roll_number: string
          status: Database["public"]["Enums"]["student_status"]
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "students"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      is_approved_member: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_owner: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_platform_owner: { Args: Record<PropertyKey, never>; Returns: boolean }
      join_class: {
        Args: {
          invite_code: string
          student_name: string
          student_roll: string
        }
        Returns: string
      }
      select_notebook_page: {
        Args: {
          p_page_number: number
          p_submission_page_id: string
          p_task_id: string
        }
        Returns: string
      }
      set_student_approval: {
        Args: {
          p_status: Database["public"]["Enums"]["student_status"]
          p_student_id: string
        }
        Returns: undefined
      }
    }
    Enums: {
      report_status: "open" | "reviewed" | "resolved"
      student_status: "pending" | "approved" | "suspended"
      task_status:
        | "draft"
        | "awaiting_review"
        | "needs_replacement"
        | "finalised"
        | "archived"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      report_status: ["open", "reviewed", "resolved"],
      student_status: ["pending", "approved", "suspended"],
      task_status: [
        "draft",
        "awaiting_review",
        "needs_replacement",
        "finalised",
        "archived",
      ],
    },
  },
} as const
