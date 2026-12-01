;; Wasm Workbench: one canonical, self-editable WAT application.
;;
;; The browser bridge supplies only semantic DOM mechanics, byte transport,
;; persistence, compiler/worker supervision and provider transport. Every
;; visible node, label, style, layout, menu, editor policy, counter behaviour and
;; agent workflow decision in this file is part of the running application.
;;
;; ABI: workbench.host. See spec/abi.json.

(module
  (import "workbench.host" "render_submit" (func $host_render (param i32 i32) (result i32)))
  (import "workbench.host" "state_size" (func $host_state_size (param i32 i32) (result i32)))
  (import "workbench.host" "state_read" (func $host_state_read (param i32 i32 i32 i32) (result i32)))
  (import "workbench.host" "state_write" (func $host_state_write (param i32 i32 i32 i32) (result i32)))

  (import "workbench.host" "request_submit" (func $host_request (param i32 i32) (result i32)))
  (import "workbench.host" "buffer_size" (func $host_buffer_size (param i32) (result i32)))
  (import "workbench.host" "buffer_read" (func $host_buffer_read (param i32 i32 i32 i32) (result i32)))
  (import "workbench.host" "buffer_retain" (func $host_buffer_retain (param i32) (result i32)))
  (import "workbench.host" "buffer_release" (func $host_buffer_release (param i32) (result i32)))




  (memory (export "memory") 3 1024)
  ;; The factory editor reads selection metadata without reading the source payload.
  (global (export "app_source_event_metadata_only") i32 (i32.const 1))

  ;; ---------------------------------------------------------------------------
  ;; Runtime pointers and ephemeral workbench state
  ;; ---------------------------------------------------------------------------
  (global $heap (mut i32) (i32.const 155648))
  (global $out_ptr (mut i32) (i32.const 0))
  (global $out_capacity (mut i32) (i32.const 0))
  (global $out_len (mut i32) (i32.const 0))
  (global $sb_len (mut i32) (i32.const 0))
  (global $sb_base (mut i32) (i32.const 0))
  (global $sb_capacity (mut i32) (i32.const 0))
  (global $state_len (mut i32) (i32.const 0))
  (global $str_len (mut i32) (i32.const 0))
  (global $line_key_len (mut i32) (i32.const 0))
  (global $view_counter (mut i32) (i32.const 1))
  (global $workspace_counter (mut i32) (i32.const 1))
  (global $active_revision (mut i32) (i32.const 0))
  (global $mobile (mut i32) (i32.const 0))
  (global $menu (mut i32) (i32.const 0))
  (global $panel (mut i32) (i32.const 0))
  (global $recovery (mut i32) (i32.const 0))
  (global $read_only (mut i32) (i32.const 0))
  (global $agent_buf (mut i32) (i32.const 0))
  (global $sel_start (mut i32) (i32.const 0))
  (global $sel_end (mut i32) (i32.const 0))
  (global $sel_line (mut i32) (i32.const 1))
  (global $sel_col (mut i32) (i32.const 1))
  (global $composer_len (mut i32) (i32.const 0))
  (global $composer_handle (mut i32) (i32.const 0))
  (global $node_depth (mut i32) (i32.const 0))
  ;; Paired length constant for the named passive data segment $s_app_note.
  ;; source_set_string updates this value and the segment bytes atomically.
  (global $len_app_note i32 (i32.const 98))

  ;; Fixed scratch regions
  ;; 13312..16384 tool schema names JSON
  ;; 16384..97536 canonical string table
  ;; 102000..108000 integer scratch
  ;; 108000..110000 action scratch
  ;; 110000..112000 call-id/name scratch
  ;; 112000..114000 line key scratch
  ;; 114000..118000 composer/find scratch
  ;; 131072..145408: canonical stylesheet; 145408.. heap: output view, state/request scratch, and agent copies

  ;; Static string pointers (see the data table below).
  (global $cls_workbench (mut i32) (i32.const 16384))
  (global $lbl_view (mut i32) (i32.const 16640))
  (global $lbl_edit (mut i32) (i32.const 16896))
  (global $lbl_run (mut i32) (i32.const 17152))
  (global $lbl_agent (mut i32) (i32.const 17408))
  (global $lbl_more (mut i32) (i32.const 17664))
  (global $lbl_workspace (mut i32) (i32.const 17920))
  (global $lbl_untitled (mut i32) (i32.const 18176))
  (global $id_app (mut i32) (i32.const 18432))
  (global $id_count (mut i32) (i32.const 18688))
  (global $lbl_increment (mut i32) (i32.const 18944))
  (global $lbl_reset (mut i32) (i32.const 19200))
  (global $lbl_source (mut i32) (i32.const 19456))
  (global $lbl_find (mut i32) (i32.const 19712))

  (global $lbl_history (mut i32) (i32.const 20224))
  (global $lbl_settings (mut i32) (i32.const 20480))
  (global $lbl_activity (mut i32) (i32.const 20736))

  (global $lbl_send (mut i32) (i32.const 21248))
  (global $lbl_stop (mut i32) (i32.const 21504))
  (global $st_saved (mut i32) (i32.const 21760))
  (global $st_saving (mut i32) (i32.const 22016))
  (global $st_unsaved (mut i32) (i32.const 22272))
  (global $lbl_running_rev (mut i32) (i32.const 22528))
  (global $lbl_new (mut i32) (i32.const 22784))
  (global $lbl_rename (mut i32) (i32.const 23040))
  (global $lbl_export (mut i32) (i32.const 23296))
  (global $lbl_import (mut i32) (i32.const 23552))
  (global $lbl_recovery (mut i32) (i32.const 23808))
  (global $lbl_check (mut i32) (i32.const 24064))
  (global $lbl_restart (mut i32) (i32.const 24320))
  (global $lbl_undo (mut i32) (i32.const 24576))
  (global $cls_menu (mut i32) (i32.const 24832))
  (global $cls_menu_right (mut i32) (i32.const 127000))
  (global $id_status_dot (mut i32) (i32.const 127200))
  (global $cls_status_dot (mut i32) (i32.const 127200))
  (global $cls_status_dot_warn (mut i32) (i32.const 127300))
  (global $cls_status_dot_muted (mut i32) (i32.const 127400))
  (global $msg_cancelled (mut i32) (i32.const 127500))
  (global $id_root (mut i32) (i32.const 25088))
  (global $id_toolbar (mut i32) (i32.const 25344))
  (global $action_run (mut i32) (i32.const 25600))
  (global $action_view (mut i32) (i32.const 25856))
  (global $action_edit (mut i32) (i32.const 26112))
  (global $action_agent (mut i32) (i32.const 26368))
  (global $action_more (mut i32) (i32.const 26624))
  (global $action_ws (mut i32) (i32.const 26880))
  (global $cls_mode_view (mut i32) (i32.const 27136))
  (global $cls_mode_edit (mut i32) (i32.const 27392))
  (global $cls_mode_agent (mut i32) (i32.const 27648))
  (global $cls_agent_open (mut i32) (i32.const 27904))
  (global $cls_main (mut i32) (i32.const 28160))


  (global $cls_counter (mut i32) (i32.const 28928))
  (global $cls_row (mut i32) (i32.const 29184))
  (global $cls_muted (mut i32) (i32.const 29440))

  (global $cls_editor (mut i32) (i32.const 29952))
  (global $cls_find_input (mut i32) (i32.const 30208))
  (global $cls_panel (mut i32) (i32.const 30464))
  (global $cls_diag_panel (mut i32) (i32.const 30720))
  (global $cls_agent_panel (mut i32) (i32.const 30976))
  (global $cls_agent_head (mut i32) (i32.const 31232))
  (global $cls_transcript (mut i32) (i32.const 31488))
  (global $cls_line (mut i32) (i32.const 31744))
  (global $cls_composer (mut i32) (i32.const 32000))
  (global $cls_composer_box (mut i32) (i32.const 32256))

  (global $cls_foot (mut i32) (i32.const 32768))
  (global $cls_status (mut i32) (i32.const 33024))

  (global $cls_menu_item (mut i32) (i32.const 33536))
  (global $cls_empty (mut i32) (i32.const 33792))

  (global $buf_source (mut i32) (i32.const 34304))
  (global $buf_composer (mut i32) (i32.const 34560))

  (global $id_history (mut i32) (i32.const 35072))
  (global $id_connections (mut i32) (i32.const 35328))
  (global $id_inc (mut i32) (i32.const 35584))
  (global $id_reset (mut i32) (i32.const 35840))
  (global $id_find (mut i32) (i32.const 36096))
  (global $id_editor (mut i32) (i32.const 36352))
  (global $id_diag (mut i32) (i32.const 36608))
  (global $id_agent_list (mut i32) (i32.const 36864))
  (global $id_lines (mut i32) (i32.const 37120))

  (global $id_status (mut i32) (i32.const 37632))
  (global $id_rev (mut i32) (i32.const 37888))
  (global $lbl_close (mut i32) (i32.const 38144))
  (global $act_restore_prefix (mut i32) (i32.const 38400))
  (global $act_diff_prefix (mut i32) (i32.const 38656))
  (global $act_connect_prefix (mut i32) (i32.const 38912))
  (global $act_diag_prefix (mut i32) (i32.const 39168))
  (global $op_run_draft (mut i32) (i32.const 39424))
  (global $op_check_draft (mut i32) (i32.const 39680))
  (global $op_source_search (mut i32) (i32.const 39936))
  (global $op_agent_turn (mut i32) (i32.const 40192))
  (global $op_agent_cancel (mut i32) (i32.const 40448))
  (global $op_agent_tool (mut i32) (i32.const 40704))
  (global $op_agent_resume (mut i32) (i32.const 40960))
  (global $op_new_workspace (mut i32) (i32.const 41216))
  (global $op_rename_workspace (mut i32) (i32.const 41472))
  (global $op_export_workspace (mut i32) (i32.const 41728))
  (global $op_import_workspace (mut i32) (i32.const 41984))
  (global $op_history_list (mut i32) (i32.const 42240))
  (global $op_history_restore (mut i32) (i32.const 42496))
  (global $op_open_settings (mut i32) (i32.const 42752))
  (global $op_activity_clear (mut i32) (i32.const 43008))
  (global $op_activity_list (mut i32) (i32.const 43520))
  (global $op_recover (mut i32) (i32.const 43264))

  (global $op_source_commit (mut i32) (i32.const 43776))
  (global $op_history_diff (mut i32) (i32.const 44032))
  (global $key_agent_count (mut i32) (i32.const 44288))
  (global $key_agent_line (mut i32) (i32.const 44544))
  (global $key_ui_mode (mut i32) (i32.const 44800))
  (global $key_ui_agent_open (mut i32) (i32.const 45056))
  (global $key_counter (mut i32) (i32.const 45312))
  (global $key_host_history (mut i32) (i32.const 45568))
  (global $key_host_connections (mut i32) (i32.const 45824))
  (global $key_host_diagnostics (mut i32) (i32.const 46080))
  (global $key_agent_session (mut i32) (i32.const 46336))
  (global $key_agent_status (mut i32) (i32.const 46592))
  (global $key_agent_activity (mut i32) (i32.const 46848))
  (global $key_agent_connection (mut i32) (i32.const 47104))
  (global $key_agent_model (mut i32) (i32.const 47360))
  (global $key_agent_callindex (mut i32) (i32.const 47616))
  (global $key_find (mut i32) (i32.const 47872))
  (global $key_host_recovery (mut i32) (i32.const 48128))
  (global $key_host_activity (mut i32) (i32.const 48384))
  (global $key_host_workspaces (mut i32) (i32.const 13216))
  (global $key_index (mut i32) (i32.const 13232))
  (global $act_switch_prefix (mut i32) (i32.const 39296))
  (global $op_switch_workspace (mut i32) (i32.const 44352))

  (global $tok_text (mut i32) (i32.const 48640))
  (global $tok_activity (mut i32) (i32.const 48896))

  (global $tok_reason (mut i32) (i32.const 49408))
  (global $val_view (mut i32) (i32.const 49664))
  (global $val_edit (mut i32) (i32.const 49920))
  (global $val_agent (mut i32) (i32.const 50176))
  (global $val_idle (mut i32) (i32.const 50432))
  (global $val_tools (mut i32) (i32.const 50688))
  (global $val_requesting (mut i32) (i32.const 50944))
  (global $val_error (mut i32) (i32.const 51200))
  (global $prefix_you (mut i32) (i32.const 51456))
  (global $prefix_agent (mut i32) (i32.const 51712))

  (global $msg_build_passed (mut i32) (i32.const 52224))
  (global $msg_running (mut i32) (i32.const 52480))

  (global $msg_restored_rev (mut i32) (i32.const 52992))
  (global $msg_no_connection (mut i32) (i32.const 53248))
  (global $msg_agent_paused (mut i32) (i32.const 53504))

  (global $msg_working (mut i32) (i32.const 54016))

  (global $key_ctrl_enter (mut i32) (i32.const 54528))
  (global $key_ctrl_s (mut i32) (i32.const 54784))
  (global $key_ctrl_f (mut i32) (i32.const 55040))
  (global $key_escape (mut i32) (i32.const 55296))
  (global $ev_click (mut i32) (i32.const 55552))
  (global $ev_input (mut i32) (i32.const 55808))
  (global $project_open (mut i32) (i32.const 0))
  (global $id_project_toggle i32 (i32.const 56000))
  (global $lbl_project_files i32 (i32.const 56015))
  (global $id_project_panel i32 (i32.const 56021))
  (global $id_project_file i32 (i32.const 56035))
  (global $id_project_name i32 (i32.const 56048))
  (global $key_project_selected i32 (i32.const 56061))
  (global $key_project_files i32 (i32.const 56082))
  (global $key_project_binary i32 (i32.const 56100))
  (global $key_project_next i32 (i32.const 56119))
  (global $key_project_prev i32 (i32.const 56139))
  (global $key_project_path i32 (i32.const 56163))
  (global $key_project_dest i32 (i32.const 56180))
  (global $key_project_branch_input i32 (i32.const 56204))
  (global $key_project_branch i32 (i32.const 56228))
  (global $key_project_branches i32 (i32.const 56247))
  (global $key_project_error i32 (i32.const 56268))
  (global $id_project_path i32 (i32.const 56286))
  (global $lbl_project_path i32 (i32.const 56299))
  (global $id_project_dest i32 (i32.const 56313))
  (global $lbl_project_dest i32 (i32.const 56333))
  (global $id_project_branch_input i32 (i32.const 56342))
  (global $lbl_project_branch i32 (i32.const 56363))
  (global $lbl_project_binary i32 (i32.const 56375))
  (global $op_project_open i32 (i32.const 56387))
  (global $op_project_next i32 (i32.const 56400))
  (global $op_project_prev i32 (i32.const 56413))
  (global $op_project_create i32 (i32.const 56430))
  (global $op_project_move i32 (i32.const 56445))
  (global $op_project_delete i32 (i32.const 56458))
  (global $op_project_branch_create i32 (i32.const 56473))
  (global $op_project_branch_checkout i32 (i32.const 56495))
  (global $lbl_project_next i32 (i32.const 56519))
  (global $lbl_project_prev i32 (i32.const 56530))
  (global $lbl_project_create i32 (i32.const 56545))
  (global $lbl_project_move i32 (i32.const 56557))
  (global $lbl_project_delete i32 (i32.const 56567))
  (global $lbl_project_branch_create i32 (i32.const 56579))
  (global $lbl_project_branch_checkout i32 (i32.const 56593))
  (global $cls_project_panel i32 (i32.const 56607))
  (global $cls_project_files i32 (i32.const 56621))
  (global $lbl_project_commit i32 (i32.const 56635))
  (global $id_project_paths i32 (i32.const 56642))
  (global $id_project_branches_row i32 (i32.const 56656))
  (global $id_project_branch_label i32 (i32.const 56698))
  (global $id_project_branch_names i32 (i32.const 56719))
  (global $entry_path i32 (i32.const 56754))
  (global $act_project_file_prefix i32 (i32.const 56766))
  (global $id_project_entry i32 (i32.const 56780))
  (global $op_project_import i32 (i32.const 56816))
  (global $op_project_download i32 (i32.const 56840))
  (global $op_project_agent_mode i32 (i32.const 56864))
  (global $lbl_project_import i32 (i32.const 56896))
  (global $lbl_project_download i32 (i32.const 56920))
  (global $lbl_project_direct i32 (i32.const 56944))
  (global $lbl_project_fork i32 (i32.const 56976))
  (global $key_project_direct i32 (i32.const 57008))
  (global $op_project_tests i32 (i32.const 57040))
  (global $lbl_project_tests i32 (i32.const 57060))
  (global $key_project_manifest i32 (i32.const 57080))
  (global $op_project_branch_delete i32 (i32.const 57112))
  (global $lbl_project_branch_delete i32 (i32.const 57136))







  (global $field_doc (mut i32) (i32.const 57856))
  (global $field_text (mut i32) (i32.const 58112))
  (global $field_width (mut i32) (i32.const 58368))
  (global $field_line (mut i32) (i32.const 58624))
  (global $field_column (mut i32) (i32.const 58880))
  (global $field_value (mut i32) (i32.const 59136))


  (global $field_payload (mut i32) (i32.const 59904))
  (global $field_workspace (mut i32) (i32.const 60160))





  (global $field_start (mut i32) (i32.const 61696))
  (global $field_end (mut i32) (i32.const 61952))


  (global $field_sel_line (mut i32) (i32.const 62720))
  (global $field_sel_col (mut i32) (i32.const 62976))

  (global $field_active (mut i32) (i32.const 63488))
  (global $field_session (mut i32) (i32.const 63744))
  (global $field_op (mut i32) (i32.const 64000))
  (global $doc_source (mut i32) (i32.const 64256))
  (global $doc_composer (mut i32) (i32.const 64512))
  (global $doc_find (mut i32) (i32.const 64768))

  (global $lbl_describe_change (mut i32) (i32.const 65280))
  (global $msg_no_activity (mut i32) (i32.const 65536))
  (global $lbl_restore_data (mut i32) (i32.const 65792))






  (global $cls_btn (mut i32) (i32.const 67584))
  (global $cls_btn_primary (mut i32) (i32.const 67840))
  (global $cls_btn_danger (mut i32) (i32.const 68096))


  (global $cls_bar (mut i32) (i32.const 68864))


  (global $cls_bar_spacer (mut i32) (i32.const 69632))


  (global $cls_activity_row (mut i32) (i32.const 70400))
  (global $cls_diag_row (mut i32) (i32.const 70656))


  (global $cls_history_row (mut i32) (i32.const 71424))
  (global $cls_conn_row (mut i32) (i32.const 71680))
  (global $cls_app_title (mut i32) (i32.const 71936))


  (global $cls_column (mut i32) (i32.const 72704))




  (global $cls_card (mut i32) (i32.const 73984))
  (global $cls_recovery_banner (mut i32) (i32.const 74240))
  (global $cls_soft_wrap (mut i32) (i32.const 74752))

  (global $cls_source_label (mut i32) (i32.const 75264))

  (global $cls_line_col (mut i32) (i32.const 75776))

  (global $cls_warning (mut i32) (i32.const 76288))


  (global $attr_placeholder (mut i32) (i32.const 77056))
  (global $attr_aria_label (mut i32) (i32.const 77312))

  (global $attr_type (mut i32) (i32.const 77824))
  (global $attr_disabled (mut i32) (i32.const 78080))
  (global $prop_value_buffer (mut i32) (i32.const 78336))
  (global $prop_source_range (mut i32) (i32.const 78592))
  (global $prop_name (mut i32) (i32.const 78848))
  (global $prop_counter (mut i32) (i32.const 79104))


  (global $id_composer_send (mut i32) (i32.const 79872))
  (global $id_composer_stop (mut i32) (i32.const 80128))
  (global $id_activity (mut i32) (i32.const 80384))
  (global $lbl_clear (mut i32) (i32.const 84512))
  (global $id_clear_activity (mut i32) (i32.const 84640))
  (global $id_activity_line_prefix (mut i32) (i32.const 85376))
  (global $id_activity_empty (mut i32) (i32.const 85632))
  (global $id_activity_panel_title (mut i32) (i32.const 85888))
  (global $id_agent_activity (mut i32) (i32.const 86144))
  (global $msg_import_failed (mut i32) (i32.const 86656))
  (global $act_close_agent (mut i32) (i32.const 86912))
  (global $field_revision (mut i32) (i32.const 87040))
  (global $msg_committed_rev (mut i32) (i32.const 87168))
  (global $cls_menu_backdrop (mut i32) (i32.const 87296))
  (global $prop_autoscroll (mut i32) (i32.const 87424))
  (global $cls_panel_backdrop (mut i32) (i32.const 87680))
  (global $msg_connect_model (mut i32) (i32.const 87936))
  (global $id_agent_hint (mut i32) (i32.const 88192))
  (global $msg_default_model (mut i32) (i32.const 88448))
  (global $id_settings (mut i32) (i32.const 80640))
  (global $id_soft_wrap (mut i32) (i32.const 80896))
  (global $id_new (mut i32) (i32.const 81152))
  (global $id_rename (mut i32) (i32.const 81408))
  (global $id_export (mut i32) (i32.const 81664))
  (global $id_import (mut i32) (i32.const 81920))
  (global $id_open_history (mut i32) (i32.const 82176))
  (global $id_recovery_open (mut i32) (i32.const 82432))
  (global $id_check (mut i32) (i32.const 82688))
  (global $id_restart (mut i32) (i32.const 82944))
  (global $id_undo (mut i32) (i32.const 83200))
  (global $id_restore_data (mut i32) (i32.const 83456))

  (global $id_close_panel (mut i32) (i32.const 83968))
  (global $id_recover_boot (mut i32) (i32.const 84224))
  (global $val_saved (mut i32) (i32.const 84480))
  (global $val_saving (mut i32) (i32.const 84736))
  (global $val_unsaved (mut i32) (i32.const 84992))
  (global $val_true (mut i32) (i32.const 85248))
  (global $val_false (mut i32) (i32.const 85504))
  (global $empty (mut i32) (i32.const 85760))

  ;; JSON/view token strings and element tags.
  (global $key_view_counter (mut i32) (i32.const 86016))
  (global $key_root (mut i32) (i32.const 86272))
  (global $key_styles (mut i32) (i32.const 86528))
  (global $key_shortcuts (mut i32) (i32.const 86784))


  (global $key_children (mut i32) (i32.const 87552))
  (global $key_attrs (mut i32) (i32.const 87808))
  (global $key_class (mut i32) (i32.const 88064))
  (global $id_host_workspace (mut i32) (i32.const 88320))
  (global $msg_self (mut i32) (i32.const 88576))
  (global $key_ui_softwrap (mut i32) (i32.const 88832))
  (global $key_id (mut i32) (i32.const 89088))
  (global $key_tag (mut i32) (i32.const 89344))
  (global $tag_div (mut i32) (i32.const 89600))
  (global $tag_button (mut i32) (i32.const 89856))
  (global $tag_span (mut i32) (i32.const 90112))
  (global $tag_main (mut i32) (i32.const 90368))
  (global $tag_header (mut i32) (i32.const 90624))
  (global $tag_section (mut i32) (i32.const 90880))
  (global $tag_textarea (mut i32) (i32.const 91136))
  (global $tag_input (mut i32) (i32.const 91392))
  (global $tag_h1 (mut i32) (i32.const 91648))
  (global $tag_p (mut i32) (i32.const 91904))
  (global $tag_footer (mut i32) (i32.const 92160))





  (global $tag_pre (mut i32) (i32.const 93696))

  (global $tag_dialog (mut i32) (i32.const 94208))



  (global $key_props (mut i32) (i32.const 95232))
  (global $key_events (mut i32) (i32.const 95488))
  (global $cls_btn_brand (mut i32) (i32.const 95744))
  (global $cls_btn_seg (mut i32) (i32.const 96000))
  (global $cls_btn_seg_on (mut i32) (i32.const 96256))
  (global $cls_btn_agent (mut i32) (i32.const 96512))
  (global $cls_pane_app (mut i32) (i32.const 96768))
  (global $cls_pane_editor (mut i32) (i32.const 97024))
  (global $sel_provider (mut i32) (i32.const 0))
  (global $lbl_provider (mut i32) (i32.const 120000))
  (global $lbl_api_key (mut i32) (i32.const 120128))
  (global $lbl_connect_provider (mut i32) (i32.const 120256))
  (global $msg_connected_new (mut i32) (i32.const 120384))
  (global $msg_connect_failed (mut i32) (i32.const 120512))
  (global $lbl_api_key_placeholder (mut i32) (i32.const 120640))
  (global $cls_secret_input (mut i32) (i32.const 120768))
  (global $val_password (mut i32) (i32.const 120896))
  (global $id_api_key (mut i32) (i32.const 121024))
  (global $id_connect_provider (mut i32) (i32.const 121152))
  (global $field_provider (mut i32) (i32.const 121280))
  (global $act_provider_prefix (mut i32) (i32.const 121408))
  (global $id_provider_prefix (mut i32) (i32.const 121536))
  (global $lbl_p_openai (mut i32) (i32.const 121664))
  (global $lbl_p_openrouter (mut i32) (i32.const 121792))
  (global $lbl_p_groq (mut i32) (i32.const 121920))
  (global $lbl_p_deepseek (mut i32) (i32.const 122048))
  (global $lbl_p_xai (mut i32) (i32.const 122176))
  (global $lbl_p_mistral (mut i32) (i32.const 122304))
  (global $lbl_p_ollama (mut i32) (i32.const 122432))







  (global $id_provider_row (mut i32) (i32.const 123456))
  (global $id_provider_label (mut i32) (i32.const 123584))
  (global $id_api_key_label (mut i32) (i32.const 123712))
  (global $op_agent_connection (mut i32) (i32.const 123840))
  (global $id_connect_row (mut i32) (i32.const 123968))
  (global $field_error (mut i32) (i32.const 124096))
  (global $id_connect_status (mut i32) (i32.const 124224))
  (global $key_connect_status (mut i32) (i32.const 124352))
  (global $lbl_p_opencode (mut i32) (i32.const 124480))
  (global $val_p_opencode (mut i32) (i32.const 124608))
  (global $lbl_p_opencode_go (mut i32) (i32.const 124736))
  (global $val_p_opencode_go (mut i32) (i32.const 124864))
  (global $key_host_models (mut i32) (i32.const 124992))
  (global $lbl_models (mut i32) (i32.const 125120))
  (global $id_models_label (mut i32) (i32.const 125248))
  (global $id_models_row (mut i32) (i32.const 125376))
  (global $act_model_prefix (mut i32) (i32.const 125504))
  (global $id_model_prefix (mut i32) (i32.const 125632))
  (global $lbl_model_sep (mut i32) (i32.const 125760))
  (global $lbl_model (mut i32) (i32.const 125888))
  (global $id_active_model (mut i32) (i32.const 126016))
  (global $lbl_p_ollama_cloud (mut i32) (i32.const 126144))
  (global $val_p_ollama_cloud (mut i32) (i32.const 126272))

  (global $lbl_restore (mut i32) (i32.const 11840))
  (global $key_from_revision (mut i32) (i32.const 11800))
  (global $key_to_revision (mut i32) (i32.const 11816))
  (global $lbl_diff (mut i32) (i32.const 11904))
  (global $key_host_diff (mut i32) (i32.const 11968))
  (global $lbl_save (mut i32) (i32.const 12032))
  (global $lbl_cancel (mut i32) (i32.const 12096))
  (global $key_ui_dialog (mut i32) (i32.const 12160))
  (global $id_rename_dialog (mut i32) (i32.const 12224))
  (global $id_rename_input (mut i32) (i32.const 12288))
  (global $id_rename_save (mut i32) (i32.const 12352))
  (global $id_rename_cancel (mut i32) (i32.const 12416))
  (global $buf_workspace_name (mut i32) (i32.const 12480))
  (global $key_open (mut i32) (i32.const 12500))
  (global $prop_readonly (mut i32) (i32.const 12608))
  (global $key_host_readonly (mut i32) (i32.const 12624))
  (global $lbl_readonly (mut i32) (i32.const 12640))
  (global $key_immediate (mut i32) (i32.const 12656))
  (global $imm_stop (mut i32) (i32.const 12736))
  (global $ev_cancel (mut i32) (i32.const 12752))
  (global $id_main (mut i32) (i32.const 97536))
  (global $id_app_title (mut i32) (i32.const 97792))
  (global $id_counter_row (mut i32) (i32.const 97856))
  (global $id_app_note (mut i32) (i32.const 97920))
  (global $lbl_ln (mut i32) (i32.const 97984))
  (global $key_tools (mut i32) (i32.const 12672))
  (global $key_continue (mut i32) (i32.const 12800))
  (global $tok_complete (mut i32) (i32.const 12832))
  (global $lbl_soft_wrap (mut i32) (i32.const 12864))
  (global $lbl_compact (mut i32) (i32.const 12896))
  (global $id_compact (mut i32) (i32.const 12912))
  (global $key_connection (mut i32) (i32.const 12928))
  (global $key_model (mut i32) (i32.const 13056))
  (global $key_data_policy (mut i32) (i32.const 13184))
  (global $key_query (mut i32) (i32.const 13248))
  (global $key_source_revision (mut i32) (i32.const 13260))

  (global $key_input (mut i32) (i32.const 11000))
  (global $val_preserve (mut i32) (i32.const 11072))
  (global $val_restore_checkpoint (mut i32) (i32.const 11200))
  (global $key_host_status (mut i32) (i32.const 11456))
  (global $id_panel (mut i32) (i32.const 11520))
  (global $id_panel_title (mut i32) (i32.const 11584))
  (global $id_panel_body (mut i32) (i32.const 11648))
  (global $id_panel_close (mut i32) (i32.const 11712))
  (global $id_agent_close (mut i32) (i32.const 11776))
  (global $key_call_id (mut i32) (i32.const 13292))
  (global $key_args (mut i32) (i32.const 13304))
  (global $tools_json (mut i32) (i32.const 13312))
  (global $field_workspace_opened i32 (i32.const 15448))
  (global $msg_agent_interrupted i32 (i32.const 15464))
  (global $id_wordmark i32 (i32.const 15600))
  (global $lbl_wordmark i32 (i32.const 130048))
  (global $project_status_open i32 (i32.const 129016))
  (global $len_ui_title i32 (i32.const 14))
  (global $lbl_preview i32 (i32.const 15624))
  (global $id_preview_content i32 (i32.const 15632))
  (global $lbl_counter_title i32 (i32.const 15648))
  (global $id_counter_title i32 (i32.const 15656))
  (global $tag_h2 i32 (i32.const 15670))
  (global $id_editor_layout i32 (i32.const 15673))
  (global $id_source_buffer i32 (i32.const 15687))
  (global $id_buffer_modeline i32 (i32.const 15701))
  (global $id_buffer_mode i32 (i32.const 15717))
  (global $lbl_wat_mode i32 (i32.const 15729))
  (global $lbl_file_mode i32 (i32.const 15733))
  (global $cls_file_active i32 (i32.const 15738))
  (global $cls_message_you i32 (i32.const 15754))
  (global $cls_message_agent i32 (i32.const 15766))
  (global $msg_no_messages i32 (i32.const 15780))
  (global $cls_agent_hint i32 (i32.const 15796))
  (global $id_agent_hint_text i32 (i32.const 15807))
  (global $id_agent_settings i32 (i32.const 15823))
  (global $cls_mode_name i32 (i32.const 15838))
  (global $id_commands i32 (i32.const 15848))
  (global $lbl_commands i32 (i32.const 15857))
  (global $id_command_hint i32 (i32.const 15866))
  (global $lbl_command_hint i32 (i32.const 15879))
  (global $cls_project_heading i32 (i32.const 15885))
  (global $key_alt_x i32 (i32.const 15903))
  (global $id_command_query i32 (i32.const 15909))
  (global $lbl_command_query i32 (i32.const 15923))
  (global $id_command_empty i32 (i32.const 15938))
  (global $msg_no_commands i32 (i32.const 15952))
  (global $act_command_enter i32 (i32.const 15973))
  (global $id_command_item i32 (i32.const 15987))
  (global $command_length (mut i32) (i32.const 0))
  (global $first_command (mut i32) (i32.const 0))
  (global $command_buffer i32 (i32.const 98100))
  (global $id_mode_spacer i32 (i32.const 16016))
  (global $lbl_setup_provider i32 (i32.const 16032))
  (global $field_input_text i32 (i32.const 16056))
  (global $command_form_open i32 (i32.const 16072))
  (global $attr_aria_haspopup i32 (i32.const 16160))
  (global $id_command_results i32 (i32.const 16180))
  (global $attr_maxlength i32 (i32.const 16196))
  (global $key_ui_buffer_mode i32 (i32.const 16208))
  (global $lbl_branch_section i32 (i32.const 16224))
  (global $command_menu_open i32 (i32.const 16252))
  (global $attr_aria_pressed i32 (i32.const 16368))
  (global $key_view_title i32 (i32.const 128000))
  (global $key_host_startup_failed i32 (i32.const 128016))
  (global $startup_link_node i32 (i32.const 128048))
  (global $startup_title i32 (i32.const 128224))
  (global $startup_copy i32 (i32.const 128272))
  (global $cls_startup i32 (i32.const 128400))
  (global $focus_menu i32 (i32.const 128432))
  (global $focus_panel i32 (i32.const 128480))
  (global $focus_source_find i32 (i32.const 128544))
  (global $field_browser_event i32 (i32.const 128608))
  (global $event_keydown i32 (i32.const 128624))
  (global $act_send i32 (i32.const 128640))
  (global $act_find i32 (i32.const 128656))
  (global $find_focused (mut i32) (i32.const 0))

  ;; All visual styling is canonical WAT data. The bridge only validates and
  ;; realizes these generic rules; it contains no product colours or class names.
  (data (i32.const 131072)
    "[{\"selector\":\":root\",\"declarations\":{\"--canvas\":\"#FFFFFF\",\"--buffer\":\"#FFFFFF\",\"--chrome\":\"#FFFFFF\",\"--quiet\":\"#F6F6F6\",\"--ink\":\"#202020\",\"--muted\":\"#5E5E5E\",\"--line\":\"#DEDEDE\",\"--control\":\"#858585\",\"--accent\":\"#252525\",\"--accent-hover\":\"#414141\",\"--accent-ink\":\"#202020\",\"--accent-soft\":\"#EEEEEE\",\"--selected\":\"#DADADA\",\"--focus\":\"#333333\",\"--good\":\"#247049\",\"--error\":\"#A02F42\",\"--error-soft\":\"#FBEFF0\",\"--warn\":\"#79531A\",\"--warn-soft\":\"#FAF4E4\",\"--top\":\"40px\",\"--bottom\":\"30px\",\"--radius\":\"3px\",\"--ui\":\"'Segoe UI Variable','Segoe UI',system-ui,sans-serif\",\"--mono\":\"'Cascadia Code','SFMono-Regular',Consolas,'Liberation Mono',monospace\"}}"
    ",{\"selector\":\"*\",\"declarations\":{\"box-sizing\":\"border-box\",\"scrollbar-color\":\"#AEAEAE #FFFFFF\"}}"
    ",{\"selector\":\"html,body\",\"declarations\":{\"margin\":\"0\",\"height\":\"100%\",\"overflow\":\"hidden\",\"background-color\":\"var(--canvas)\",\"color\":\"var(--ink)\",\"font-family\":\"var(--ui)\",\"font-size\":\"14px\",\"line-height\":\"1.45\"}}"
    ",{\"selector\":\"::selection\",\"declarations\":{\"background-color\":\"var(--selected)\",\"color\":\"var(--ink)\"}}"
    ",{\"selector\":\".workbench\",\"declarations\":{\"display\":\"grid\",\"grid-template-rows\":\"var(--top) minmax(0,1fr) var(--bottom)\",\"height\":\"100dvh\",\"min-height\":\"0\",\"overflow\":\"hidden\",\"background-color\":\"var(--canvas)\"}}"
    ",{\"selector\":\".bar\",\"declarations\":{\"display\":\"flex\",\"align-items\":\"center\",\"gap\":\"4px\",\"padding\":\"0 10px\",\"border-bottom\":\"1px solid var(--line)\",\"background-color\":\"var(--chrome)\",\"min-width\":\"0\"}}"
    ",{\"selector\":\".wordmark\",\"declarations\":{\"font-size\":\"13px\",\"font-weight\":\"700\",\"letter-spacing\":\"-0.01em\",\"white-space\":\"nowrap\",\"padding-right\":\"9px\",\"border-right\":\"1px solid var(--line)\",\"margin-right\":\"3px\"}}"
    ",{\"selector\":\".bar-spacer\",\"declarations\":{\"flex\":\"1 1 auto\",\"min-width\":\"0\"}}"
    ",{\"selector\":\"button,input,textarea,select\",\"declarations\":{\"font\":\"inherit\",\"color\":\"inherit\"}}"
    ",{\"selector\":\".btn,.btn-brand,.btn-seg,.btn-agent,.menu-item\",\"declarations\":{\"display\":\"inline-flex\",\"align-items\":\"center\",\"justify-content\":\"center\",\"min-height\":\"28px\",\"padding\":\"2px 8px\",\"border\":\"1px solid var(--control)\",\"border-radius\":\"var(--radius)\",\"background-color\":\"var(--buffer)\",\"color\":\"var(--ink)\",\"font-size\":\"12px\",\"font-weight\":\"600\",\"cursor\":\"pointer\",\"white-space\":\"nowrap\",\"transition\":\"background-color 120ms ease-out, border-color 120ms ease-out\"}}"
    ",{\"selector\":\".btn:hover,.btn-brand:hover,.btn-seg:hover,.btn-agent:hover,.menu-item:hover\",\"declarations\":{\"background-color\":\"var(--accent-soft)\",\"border-color\":\"var(--control)\",\"color\":\"var(--accent-ink)\"}}"
    ",{\"selector\":\".btn-brand\",\"declarations\":{\"min-width\":\"0\",\"max-width\":\"min(27vw,240px)\",\"display\":\"block\",\"overflow\":\"hidden\",\"text-overflow\":\"ellipsis\",\"background-color\":\"var(--quiet)\"}}"
    ",{\"selector\":\".btn-seg,.btn-agent\",\"declarations\":{\"border\":\"1px solid transparent\",\"background-color\":\"transparent\",\"color\":\"var(--muted)\"}}"
    ",{\"selector\":\".btn-seg.on,.file-active\",\"declarations\":{\"background-color\":\"var(--accent-soft)\",\"border-color\":\"#BDBDBD\",\"color\":\"var(--accent-ink)\"}}"
    ",{\"selector\":\".btn.primary\",\"declarations\":{\"background-color\":\"var(--accent)\",\"border-color\":\"var(--accent)\",\"color\":\"#FFFFFF\",\"padding-left\":\"12px\",\"padding-right\":\"12px\"}}"
    ",{\"selector\":\".btn.primary:hover\",\"declarations\":{\"background-color\":\"var(--accent-hover)\",\"border-color\":\"var(--accent-hover)\",\"color\":\"#FFFFFF\"}}"
    ",{\"selector\":\".btn.danger\",\"declarations\":{\"color\":\"var(--error)\",\"border-color\":\"#B08392\"}}"
    ",{\"selector\":\".btn.danger:hover\",\"declarations\":{\"background-color\":\"var(--error-soft)\",\"color\":\"var(--error)\"}}"
    ",{\"selector\":\"button:disabled,button:disabled:hover\",\"declarations\":{\"opacity\":\"0.52\",\"cursor\":\"not-allowed\"}}"
    ",{\"selector\":\"button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible\",\"declarations\":{\"outline\":\"2px solid var(--focus)\",\"outline-offset\":\"2px\"}}"
    ",{\"selector\":\"textarea:focus-visible\",\"declarations\":{\"outline\":\"2px solid var(--focus)\",\"outline-offset\":\"-2px\"}}"
    ",{\"selector\":\".main\",\"declarations\":{\"position\":\"relative\",\"display\":\"flex\",\"gap\":\"0\",\"padding\":\"0\",\"min-width\":\"0\",\"min-height\":\"0\",\"overflow\":\"hidden\"}}"
    ",{\"selector\":\".pane,.agent-panel\",\"declarations\":{\"display\":\"flex\",\"flex-direction\":\"column\",\"min-width\":\"0\",\"min-height\":\"0\",\"overflow\":\"hidden\",\"border\":\"0\",\"border-radius\":\"0\",\"background-color\":\"var(--buffer)\"}}"
    ",{\"selector\":\".pane\",\"declarations\":{\"flex\":\"1 1 auto\"}}"
    ",{\"selector\":\".app-card > .app-title,.source-label,.agent-head\",\"declarations\":{\"margin\":\"0\",\"display\":\"flex\",\"align-items\":\"center\",\"gap\":\"8px\",\"min-height\":\"36px\",\"flex-shrink\":\"0\",\"padding\":\"3px 10px\",\"background-color\":\"var(--chrome)\",\"border-bottom\":\"1px solid var(--line)\",\"font-size\":\"13px\",\"font-weight\":\"650\"}}"
    ",{\"selector\":\".preview-content\",\"declarations\":{\"padding\":\"20px 16px\",\"min-height\":\"0\",\"overflow\":\"auto\"}}"
    ",{\"selector\":\".preview-content > h2\",\"declarations\":{\"font-size\":\"14px\",\"font-weight\":\"650\",\"margin\":\"0 0 8px\"}}"
    ",{\"selector\":\".preview-content > .counter\",\"declarations\":{\"font-family\":\"var(--mono)\",\"font-size\":\"34px\",\"font-variant-numeric\":\"tabular-nums\",\"letter-spacing\":\"-0.035em\",\"line-height\":\"1.08\",\"margin\":\"0 0 12px\",\"color\":\"var(--ink)\"}}"
    ",{\"selector\":\".preview-content > .row\",\"declarations\":{\"margin\":\"0 0 12px\"}}"
    ",{\"selector\":\".preview-content > p\",\"declarations\":{\"margin\":\"0\",\"max-width\":\"68ch\",\"line-height\":\"1.65\",\"color\":\"var(--muted)\"}}"
    ",{\"selector\":\".row\",\"declarations\":{\"display\":\"flex\",\"align-items\":\"center\",\"gap\":\"6px\",\"flex-wrap\":\"wrap\"}}"
    ",{\"selector\":\".column\",\"declarations\":{\"display\":\"flex\",\"flex-direction\":\"column\",\"gap\":\"12px\",\"min-height\":\"0\"}}"
    ",{\"selector\":\".wrap\",\"declarations\":{\"flex-wrap\":\"wrap\"}}"
    ",{\"selector\":\".flex\",\"declarations\":{\"flex\":\"1 1 auto\"}}"
    ",{\"selector\":\".muted,.empty,.activity-row\",\"declarations\":{\"color\":\"var(--muted)\"}}"
    ",{\"selector\":\".mono,.project-name,.project-files,.buffer-modeline,.foot,textarea.editor,.activity-row,.diag-row,.history-row,.command-hint\",\"declarations\":{\"font-family\":\"var(--mono)\"}}"
    ",{\"selector\":\".editor-layout,.source-buffer\",\"declarations\":{\"display\":\"flex\",\"flex\":\"1 1 auto\",\"min-height\":\"0\",\"min-width\":\"0\"}}"
    ",{\"selector\":\".source-buffer\",\"declarations\":{\"flex-direction\":\"column\",\"background-color\":\"var(--buffer)\"}}"
    ",{\"selector\":\".source-label\",\"declarations\":{\"padding\":\"5px 10px\"}}"
    ",{\"selector\":\".project-name\",\"declarations\":{\"display\":\"block\",\"flex\":\"1 1 auto\",\"min-width\":\"0\",\"margin\":\"0\",\"overflow\":\"hidden\",\"text-overflow\":\"ellipsis\",\"white-space\":\"nowrap\",\"font-size\":\"12px\",\"font-weight\":\"650\"}}"
    ",{\"selector\":\"input,select\",\"declarations\":{\"accent-color\":\"var(--accent)\",\"caret-color\":\"var(--accent)\"}}"
    ",{\"selector\":\".find-input,.secret-input,.command-query\",\"declarations\":{\"height\":\"28px\",\"min-width\":\"0\",\"padding\":\"0 8px\",\"border\":\"1px solid var(--control)\",\"border-radius\":\"var(--radius)\",\"background-color\":\"var(--buffer)\",\"font-size\":\"12px\"}}"
    ",{\"selector\":\"input::placeholder,textarea::placeholder\",\"declarations\":{\"color\":\"var(--muted)\",\"opacity\":\"1\"}}"
    ",{\"selector\":\".source-label .find-input\",\"declarations\":{\"width\":\"min(29%,184px)\"}}"
    ",{\"selector\":\".secret-input\",\"declarations\":{\"width\":\"100%\",\"max-width\":\"420px\"}}"
    ",{\"selector\":\"textarea.editor\",\"declarations\":{\"flex\":\"1 1 auto\",\"width\":\"100%\",\"min-height\":\"0\",\"margin\":\"0\",\"padding\":\"10px 12px\",\"border\":\"0\",\"background\":\"var(--buffer)\",\"caret-color\":\"var(--accent)\",\"font-size\":\"13px\",\"line-height\":\"1.65\",\"resize\":\"none\",\"white-space\":\"pre\",\"overflow\":\"auto\",\"tab-size\":\"2\"}}"
    ",{\"selector\":\"textarea.editor.soft-wrap\",\"declarations\":{\"white-space\":\"pre-wrap\",\"overflow-wrap\":\"anywhere\"}}"
    ",{\"selector\":\".buffer-modeline\",\"declarations\":{\"display\":\"flex\",\"align-items\":\"center\",\"gap\":\"9px\",\"min-height\":\"24px\",\"padding\":\"2px 10px\",\"border-top\":\"1px solid var(--line)\",\"background-color\":\"var(--chrome)\",\"color\":\"var(--muted)\",\"font-size\":\"11px\",\"white-space\":\"nowrap\",\"flex-shrink\":\"0\"}}"
    ",{\"selector\":\".line-col\",\"declarations\":{\"margin-left\":\"auto\",\"font-variant-numeric\":\"tabular-nums\"}}"
    ",{\"selector\":\".diag-panel\",\"declarations\":{\"display\":\"flex\",\"flex-direction\":\"column\",\"gap\":\"3px\",\"max-height\":\"120px\",\"overflow\":\"auto\",\"border-top\":\"1px solid var(--line)\",\"padding\":\"5px 8px\",\"background-color\":\"var(--error-soft)\"}}"
    ",{\"selector\":\".diag-row\",\"declarations\":{\"display\":\"block\",\"width\":\"100%\",\"padding\":\"4px 7px\",\"border\":\"1px solid transparent\",\"border-radius\":\"4px\",\"background\":\"transparent\",\"color\":\"var(--error)\",\"font-size\":\"12px\",\"text-align\":\"left\",\"cursor\":\"pointer\",\"overflow-wrap\":\"anywhere\"}}"
    ",{\"selector\":\".diag-row:hover\",\"declarations\":{\"background\":\"var(--buffer)\",\"border-color\":\"var(--line)\"}}"
    ",{\"selector\":\".diag-row.warning,.warning\",\"declarations\":{\"color\":\"var(--warn)\"}}"
    ",{\"selector\":\".project-panel\",\"declarations\":{\"display\":\"flex\",\"flex-direction\":\"column\",\"flex\":\"0 0 clamp(176px,30%,230px)\",\"gap\":\"10px\",\"padding\":\"9px\",\"overflow\":\"auto\",\"border-right\":\"1px solid var(--line)\",\"background-color\":\"var(--chrome)\",\"min-height\":\"0\",\"min-width\":\"0\"}}"
    ",{\"selector\":\".project-files\",\"declarations\":{\"display\":\"flex\",\"flex-direction\":\"column\",\"gap\":\"2px\",\"flex-shrink\":\"0\"}}"
    ",{\"selector\":\".project-files > .btn\",\"declarations\":{\"display\":\"block\",\"text-align\":\"left\",\"max-width\":\"100%\",\"overflow\":\"hidden\",\"text-overflow\":\"ellipsis\",\"font-size\":\"12px\",\"font-weight\":\"500\",\"min-height\":\"28px\"}}"
    ",{\"selector\":\".project-panel > .row\",\"declarations\":{\"padding\":\"0 0 9px\",\"border-bottom\":\"1px solid var(--line)\",\"align-items\":\"flex-start\",\"flex-shrink\":\"0\"}}"
    ",{\"selector\":\".project-panel input\",\"declarations\":{\"width\":\"100%\"}}"
    ",{\"selector\":\".project-panel .muted\",\"declarations\":{\"overflow-wrap\":\"anywhere\",\"font-size\":\"12px\"}}"
    ",{\"selector\":\".project-status:not(:empty)\",\"declarations\":{\"flex-shrink\":\"0\",\"max-height\":\"5em\",\"overflow\":\"auto\",\"overflow-wrap\":\"anywhere\",\"padding\":\"5px 10px\",\"border-bottom\":\"1px solid var(--line)\",\"background-color\":\"var(--quiet)\",\"font-size\":\"12px\"}}"
    ",{\"selector\":\".project-heading\",\"declarations\":{\"flex\":\"1 0 auto\",\"margin\":\"0\",\"font-size\":\"12px\",\"font-weight\":\"650\"}}"
    ",{\"selector\":\".project-panel .row > .project-heading\",\"declarations\":{\"padding\":\"2px 0\",\"min-width\":\"45%\"}}"
    ",{\"selector\":\".agent-panel\",\"declarations\":{\"flex\":\"0 0 clamp(280px,31vw,440px)\",\"background-color\":\"var(--buffer)\",\"border-left\":\"1px solid var(--line)\"}}"
    ",{\"selector\":\".agent-head\",\"declarations\":{\"justify-content\":\"flex-start\"}}"
    ",{\"selector\":\".agent-head .app-title\",\"declarations\":{\"margin\":\"0\",\"font-size\":\"inherit\",\"font-weight\":\"700\"}}"
    ",{\"selector\":\".agent-head .muted\",\"declarations\":{\"min-width\":\"0\",\"overflow\":\"hidden\",\"text-overflow\":\"ellipsis\",\"white-space\":\"nowrap\",\"font-weight\":\"450\",\"font-size\":\"12px\"}}"
    ",{\"selector\":\".agent-head > .btn\",\"declarations\":{\"margin-left\":\"auto\"}}"
    ",{\"selector\":\".transcript\",\"declarations\":{\"flex\":\"1 1 auto\",\"overflow-y\":\"auto\",\"padding\":\"12px\",\"display\":\"flex\",\"flex-direction\":\"column\",\"gap\":\"10px\",\"min-height\":\"0\"}}"
    ",{\"selector\":\".line\",\"declarations\":{\"white-space\":\"pre-wrap\",\"overflow-wrap\":\"anywhere\",\"font-size\":\"13px\"}}"
    ",{\"selector\":\".transcript .empty\",\"declarations\":{\"padding\":\"3px 1px\",\"max-width\":\"45ch\"}}"
    ",{\"selector\":\".message-you,.message-agent\",\"declarations\":{\"padding\":\"8px 10px\",\"border-radius\":\"var(--radius)\",\"white-space\":\"pre-wrap\",\"overflow-wrap\":\"anywhere\",\"font-size\":\"13px\",\"line-height\":\"1.55\"}}"
    ",{\"selector\":\".message-you\",\"declarations\":{\"background-color\":\"var(--quiet)\",\"color\":\"var(--accent-ink)\"}}"
    ",{\"selector\":\".message-agent\",\"declarations\":{\"background-color\":\"var(--buffer)\",\"padding-left\":\"0\",\"padding-right\":\"0\"}}"
    ",{\"selector\":\".activity-row\",\"declarations\":{\"font-size\":\"11px\",\"white-space\":\"pre-wrap\",\"overflow-wrap\":\"anywhere\",\"border-top\":\"1px solid var(--line)\",\"padding\":\"7px 0\"}}"
    ",{\"selector\":\".agent-hint\",\"declarations\":{\"display\":\"flex\",\"flex-wrap\":\"wrap\",\"align-items\":\"center\",\"gap\":\"7px 10px\",\"padding\":\"9px 12px\",\"color\":\"var(--muted)\",\"background-color\":\"var(--buffer)\",\"border-bottom\":\"1px solid var(--line)\",\"font-size\":\"12px\"}}"
    ",{\"selector\":\".composer\",\"declarations\":{\"display\":\"flex\",\"flex-direction\":\"column\",\"gap\":\"6px\",\"padding\":\"8px 10px\",\"border-top\":\"1px solid var(--line)\",\"background-color\":\"var(--chrome)\",\"flex-shrink\":\"0\"}}"
    ",{\"selector\":\"textarea.composer-box\",\"declarations\":{\"width\":\"100%\",\"min-height\":\"64px\",\"max-height\":\"220px\",\"padding\":\"9px 10px\",\"border\":\"1px solid var(--control)\",\"border-radius\":\"var(--radius)\",\"background\":\"var(--buffer)\",\"caret-color\":\"var(--accent)\",\"font\":\"inherit\",\"font-size\":\"13px\",\"resize\":\"vertical\"}}"
    ",{\"selector\":\".foot\",\"declarations\":{\"display\":\"flex\",\"align-items\":\"center\",\"gap\":\"9px\",\"padding\":\"0 10px\",\"border-top\":\"1px solid var(--line)\",\"background-color\":\"var(--buffer)\",\"font-size\":\"11px\",\"color\":\"var(--accent-ink)\",\"white-space\":\"nowrap\",\"min-width\":\"0\"}}"
    ",{\"selector\":\".foot .btn\",\"declarations\":{\"min-height\":\"24px\",\"padding\":\"1px 6px\",\"font-size\":\"11px\",\"flex-shrink\":\"0\",\"background-color\":\"transparent\",\"border-color\":\"transparent\"}}"
    ",{\"selector\":\".foot .status,.foot .muted\",\"declarations\":{\"min-width\":\"0\",\"overflow\":\"hidden\",\"text-overflow\":\"ellipsis\"}}"
    ",{\"selector\":\".foot .btn:hover\",\"declarations\":{\"background\":\"var(--quiet)\"}}"
    ",{\"selector\":\".mode-name\",\"declarations\":{\"background\":\"var(--quiet)\",\"color\":\"var(--ink)\",\"padding\":\"2px 7px\",\"border-radius\":\"var(--radius)\",\"font-weight\":\"650\",\"white-space\":\"nowrap\"}}"
    ",{\"selector\":\".status\",\"declarations\":{\"font-weight\":\"650\"}}"
    ",{\"selector\":\".status-dot\",\"declarations\":{\"display\":\"inline-block\",\"width\":\"7px\",\"height\":\"7px\",\"border-radius\":\"50%\",\"background-color\":\"var(--good)\",\"flex-shrink\":\"0\"}}"
    ",{\"selector\":\".status-dot.muted\",\"declarations\":{\"background-color\":\"var(--muted)\"}}"
    ",{\"selector\":\".status-dot.warn\",\"declarations\":{\"background-color\":\"var(--warn)\"}}"
    ",{\"selector\":\".command-hint\",\"declarations\":{\"color\":\"var(--muted)\",\"font-size\":\"11px\",\"white-space\":\"nowrap\"}}"
    ",{\"selector\":\".menu-backdrop,.panel-backdrop\",\"declarations\":{\"position\":\"fixed\",\"top\":\"var(--top)\",\"right\":\"0\",\"bottom\":\"var(--bottom)\",\"left\":\"0\",\"z-index\":\"7\"}}"
    ",{\"selector\":\".panel-backdrop\",\"declarations\":{\"background\":\"transparent\",\"z-index\":\"9\"}}"
    ",{\"selector\":\".menu\",\"declarations\":{\"position\":\"fixed\",\"top\":\"var(--top)\",\"left\":\"10px\",\"z-index\":\"8\",\"display\":\"flex\",\"flex-direction\":\"column\",\"gap\":\"0\",\"width\":\"max-content\",\"min-width\":\"206px\",\"max-width\":\"calc(100vw - 32px)\",\"max-height\":\"calc(100dvh - var(--top) - var(--bottom) - 10px)\",\"overflow\":\"auto\",\"padding\":\"4px\",\"border-radius\":\"var(--radius)\",\"background-color\":\"var(--buffer)\",\"box-shadow\":\"0 4px 12px rgba(0,0,0,0.10)\",\"border\":\"1px solid var(--line)\"}}"
    ",{\"selector\":\".menu-right\",\"declarations\":{\"left\":\"auto\",\"right\":\"10px\"}}"
    ",{\"selector\":\".menu-item\",\"declarations\":{\"display\":\"block\",\"text-align\":\"left\",\"width\":\"100%\",\"min-height\":\"31px\",\"border\":\"1px solid transparent\",\"overflow\":\"hidden\",\"text-overflow\":\"ellipsis\"}}"
    ",{\"selector\":\".command-menu\",\"declarations\":{\"top\":\"auto\",\"bottom\":\"var(--bottom)\",\"left\":\"0\",\"transform\":\"none\",\"width\":\"auto\",\"max-height\":\"min(48dvh,420px)\",\"gap\":\"3px\",\"padding\":\"6px 9px\",\"overflow\":\"hidden\",\"right\":\"0\",\"min-width\":\"0\",\"max-width\":\"none\",\"border-radius\":\"0\",\"border\":\"0\",\"border-top\":\"1px solid var(--control)\",\"box-shadow\":\"0 -3px 10px rgba(0,0,0,0.06)\"}}"
    ",{\"selector\":\".command-menu form\",\"declarations\":{\"flex-shrink\":\"0\"}}"
    ",{\"selector\":\".command-results\",\"declarations\":{\"min-height\":\"0\",\"overflow-y\":\"auto\",\"padding\":\"2px\"}}"
    ",{\"selector\":\".command-results .menu-item:first-of-type\",\"declarations\":{\"background-color\":\"var(--accent-soft)\",\"color\":\"var(--accent-ink)\"}}"
    ",{\"selector\":\".command-query\",\"declarations\":{\"width\":\"100%\",\"height\":\"32px\",\"flex-shrink\":\"0\"}}"
    ",{\"selector\":\".command-menu .empty\",\"declarations\":{\"padding\":\"7px 8px\"}}"
    ",{\"selector\":\".panel\",\"declarations\":{\"position\":\"fixed\",\"top\":\"var(--top)\",\"right\":\"0\",\"bottom\":\"var(--bottom)\",\"z-index\":\"10\",\"width\":\"min(440px,100vw)\",\"display\":\"flex\",\"flex-direction\":\"column\",\"gap\":\"0\",\"background-color\":\"var(--buffer)\",\"border-radius\":\"0\",\"box-shadow\":\"none\",\"overflow\":\"hidden\",\"border-left\":\"1px solid var(--line)\"}}"
    ",{\"selector\":\".panel > .row\",\"declarations\":{\"padding\":\"3px 10px\",\"min-height\":\"36px\",\"flex-shrink\":\"0\",\"background-color\":\"var(--chrome)\",\"border-bottom\":\"1px solid var(--line)\"}}"
    ",{\"selector\":\".panel > .row > .btn:first-of-type\",\"declarations\":{\"margin-left\":\"auto\"}}"
    ",{\"selector\":\".panel > .column,.panel > .transcript\",\"declarations\":{\"padding\":\"10px\",\"overflow-y\":\"auto\"}}"
    ",{\"selector\":\".panel .app-title,.card .app-title\",\"declarations\":{\"font-size\":\"14px\",\"font-weight\":\"700\"}}"
    ",{\"selector\":\".history-row,.conn-row\",\"declarations\":{\"display\":\"flex\",\"align-items\":\"center\",\"flex-wrap\":\"wrap\",\"gap\":\"5px\",\"padding\":\"7px\",\"border-bottom\":\"1px solid var(--line)\",\"font-size\":\"12px\",\"overflow-wrap\":\"anywhere\",\"text-align\":\"left\"}}"
    ",{\"selector\":\".conn-row\",\"declarations\":{\"background-color\":\"var(--chrome)\",\"border-radius\":\"0\",\"border-left\":\"0\",\"border-right\":\"0\",\"border-top\":\"0\"}}"
    ",{\"selector\":\".history-row:hover,.conn-row:hover\",\"declarations\":{\"background-color\":\"var(--quiet)\"}}"
    ",{\"selector\":\".history-row .btn:first-of-type\",\"declarations\":{\"margin-left\":\"auto\"}}"
    ",{\"selector\":\".panel .empty\",\"declarations\":{\"padding\":\"4px 1px\"}}"
    ",{\"selector\":\".card\",\"declarations\":{\"padding\":\"14px\",\"border\":\"1px solid var(--line)\",\"border-radius\":\"var(--radius)\",\"background-color\":\"var(--chrome)\"}}"
    ",{\"selector\":\"dialog\",\"declarations\":{\"padding\":\"18px\",\"border\":\"0\",\"border-radius\":\"var(--radius)\",\"max-width\":\"min(480px,calc(100vw - 30px))\",\"background-color\":\"var(--buffer)\",\"color\":\"var(--ink)\",\"box-shadow\":\"0 6px 20px rgba(0,0,0,0.14)\",\"width\":\"min(355px,calc(100vw - 24px))\"}}"
    ",{\"selector\":\"dialog::backdrop\",\"declarations\":{\"background\":\"rgba(0,0,0,0.16)\"}}"
    ",{\"selector\":\".recovery-banner\",\"declarations\":{\"display\":\"flex\",\"align-items\":\"center\",\"gap\":\"8px\",\"padding\":\"6px 10px\",\"border-bottom\":\"1px solid var(--line)\",\"background\":\"var(--warn-soft)\",\"color\":\"var(--warn)\",\"font-size\":\"12px\"}}"
    ",{\"selector\":\".main:has(.recovery-banner)\",\"declarations\":{\"padding-top\":\"37px\"}}"
    ",{\"selector\":\".main > .recovery-banner\",\"declarations\":{\"position\":\"absolute\",\"top\":\"0\",\"left\":\"0\",\"right\":\"0\",\"border-radius\":\"0\",\"min-height\":\"37px\",\"padding\":\"3px 10px\"}}"
    ",{\"selector\":\".hidden\",\"declarations\":{\"display\":\"none\"}}"
    ",{\"selector\":\".sr-only\",\"declarations\":{\"position\":\"absolute\",\"width\":\"1px\",\"height\":\"1px\",\"padding\":\"0\",\"margin\":\"-1px\",\"overflow\":\"hidden\",\"clip\":\"rect(0, 0, 0, 0)\",\"white-space\":\"nowrap\",\"border\":\"0\"}}"
    ",{\"selector\":\".wordmark,.hidden-mobile\",\"declarations\":{\"display\":\"none\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".bar\",\"declarations\":{\"padding\":\"0 6px\",\"gap\":\"3px\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".btn-brand\",\"declarations\":{\"max-width\":\"min(29vw,135px)\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".mode-view .agent-panel,.mode-edit .agent-panel\",\"declarations\":{\"display\":\"none\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".mode-agent .agent-panel\",\"declarations\":{\"flex\":\"1 1 auto\",\"border-left\":\"0\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".menu-right\",\"declarations\":{\"right\":\"6px\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".menu:not(.menu-right):not(.command-menu)\",\"declarations\":{\"left\":\"6px\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".panel\",\"declarations\":{\"left\":\"0\",\"right\":\"0\",\"width\":\"auto\",\"border-left\":\"0\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".editor-layout\",\"declarations\":{\"flex-direction\":\"column\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".project-panel\",\"declarations\":{\"flex\":\"0 0 auto\",\"max-height\":\"40%\",\"border-right\":\"0\",\"border-bottom\":\"1px solid var(--line)\",\"gap\":\"7px\",\"padding\":\"8px\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".project-panel input\",\"declarations\":{\"width\":\"min(100%,178px)\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".project-panel > .row\",\"declarations\":{\"padding\":\"0 0 6px\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".project-files\",\"declarations\":{\"flex-direction\":\"row\",\"flex-wrap\":\"wrap\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".foot\",\"declarations\":{\"padding\":\"0 7px\",\"gap\":\"6px\"},\"media\":\"(max-width: 760px)\"}"
    ",{\"selector\":\".bar .btn,.bar .btn-seg,.bar .btn-agent\",\"declarations\":{\"padding-left\":\"6px\",\"padding-right\":\"6px\"},\"media\":\"(max-width: 400px)\"}"
    ",{\"selector\":\".foot .mode-name\",\"declarations\":{\"display\":\"none\"},\"media\":\"(max-width: 400px)\"}"
    ",{\"selector\":\".command-hint\",\"declarations\":{\"display\":\"none\"},\"media\":\"(max-width: 420px)\"}"
    ",{\"selector\":\".foot\",\"declarations\":{\"padding\":\"0 6px\",\"gap\":\"4px\"},\"media\":\"(max-width: 420px)\"}"
    ",{\"selector\":\".foot .status\",\"declarations\":{\"min-width\":\"5ch\"},\"media\":\"(max-width: 420px)\"}"
    ",{\"selector\":\"textarea.composer-box\",\"declarations\":{\"min-height\":\"48px\"},\"media\":\"(max-height: 460px)\"}"
    ",{\"selector\":\".composer\",\"declarations\":{\"padding\":\"6px 9px\",\"gap\":\"5px\"},\"media\":\"(max-height: 460px)\"}"
    ",{\"selector\":\".btn,.btn-brand,.btn-seg,.btn-agent,.menu-item\",\"declarations\":{\"transition\":\"none\"},\"media\":\"(prefers-reduced-motion: reduce)\"}"
    ",{\"selector\":\".startup-failure\",\"declarations\":{\"display\":\"block\",\"padding\":\"24px 16px\",\"max-width\":\"66ch\",\"overflow-wrap\":\"anywhere\"}}"
    ",{\"selector\":\".startup-failure h1\",\"declarations\":{\"margin\":\"0 0 8px\",\"font-size\":\"19px\"}}"
    ",{\"selector\":\".startup-failure p\",\"declarations\":{\"margin\":\"0 0 16px\",\"color\":\"var(--muted)\"}}]"
    "\00")

  ;; The application chooses which implemented tools it advertises to the model.
  (data (i32.const 13312) "[\"workspace_describe\",\"workspace_list_files\",\"workspace_read_file\",\"workspace_apply_files\",\"workspace_commit\",\"workspace_create_branch\",\"workspace_checkout_branch\",\"workspace_delete_branch\",\"source_outline\",\"source_read\",\"source_apply_edits\",\"source_replace\",\"source_set_string\",\"asset_read\",\"asset_write\",\"build_compile\",\"wasm_inspect\",\"wasm_read\",\"runtime_memory_info\",\"runtime_memory_read\",\"runtime_memory_write\",\"runtime_memory_grow\",\"runtime_globals\",\"runtime_global_set\",\"runtime_tables\",\"runtime_call\",\"runtime_start_trial\",\"runtime_stop\",\"ui_snapshot\",\"ui_act\",\"state_read\",\"state_apply\",\"runtime_logs\",\"tests_run\",\"runtime_promote\",\"history_list\",\"history_diff\",\"history_restore\"]\00")

  ;; Canonical labels, ids, class names, state keys and request tokens.
  (data (i32.const 15448) "workspaceOpened\00")
  (data (i32.const 15464) "Agent turn interrupted when the workspace reopened.\00")
  (data (i32.const 15600) "wordmark\00")
  (data (i32.const 15624) "Preview\00")
  (data (i32.const 15632) "preview-content\00")
  (data (i32.const 15648) "Counter\00")
  (data (i32.const 15656) "counter-title\00")
  (data (i32.const 15670) "h2\00")
  (data (i32.const 15673) "editor-layout\00")
  (data (i32.const 15687) "source-buffer\00")
  (data (i32.const 15701) "buffer-modeline\00")
  (data (i32.const 15717) "buffer-mode\00")
  (data (i32.const 15729) "WAT\00")
  (data (i32.const 15733) "File\00")
  (data (i32.const 15738) "btn file-active\00")
  (data (i32.const 15754) "message-you\00")
  (data (i32.const 15766) "message-agent\00")
  (data (i32.const 15780) "No messages yet\00")
  (data (i32.const 15796) "agent-hint\00")
  (data (i32.const 15807) "agent-hint-text\00")
  (data (i32.const 15823) "agent-settings\00")
  (data (i32.const 15838) "mode-name\00")
  (data (i32.const 15848) "commands\00")
  (data (i32.const 15857) "Commands\00")
  (data (i32.const 15866) "command-hint\00")
  (data (i32.const 15879) "Alt+X\00")
  (data (i32.const 15885) "project-heading\00")
  (data (i32.const 15903) "alt+x\00")
  (data (i32.const 15909) "command-query\00")
  (data (i32.const 15923) "Find a command\00")
  (data (i32.const 15938) "command-empty\00")
  (data (i32.const 15952) "No matching commands\00")
  (data (i32.const 15973) "command-enter\00")
  (data (i32.const 15987) "command-item\00")
  (data (i32.const 16016) "mode-spacer\00")
  (data (i32.const 16032) "Set up provider\00")
  (data (i32.const 16056) "inputText\00")
  (data (i32.const 16072) "{\"id\":\"command-search\",\"tag\":\"form\",\"events\":{\"submit\":\"command-enter\"},\"children\":[\00")
  (data (i32.const 16160) "aria-haspopup\00")
  (data (i32.const 16180) "command-results\00")
  (data (i32.const 16196) "maxlength\00")
  (data (i32.const 16208) "ui.bufferMode\00")
  (data (i32.const 16224) "Branch\00")
  (data (i32.const 16252) "{\"id\":\"menu\",\"tag\":\"div\",\"attrs\":{\"class\":\"menu command-menu\",\"role\":\"dialog\",\"aria-label\":\"Commands\"},\"children\":[\00")
  (data (i32.const 16368) "aria-pressed\00")
  (data (i32.const 16384) "workbench\00")
  (data (i32.const 16640) "View\00")
  (data (i32.const 16896) "Edit\00")
  (data (i32.const 17152) "Run\00")
  (data (i32.const 17408) "Agent\00")
  (data (i32.const 17664) "More\00")
  (data (i32.const 17920) "Workspace\00")
  (data (i32.const 18176) "Untitled\00")
  (data (i32.const 18432) "app\00")
  (data (i32.const 18688) "count-value\00")
  (data (i32.const 18944) "Increment\00")
  (data (i32.const 19200) "Reset\00")
  (data (i32.const 19456) "Source\00")
  (data (i32.const 19712) "Find\00")

  (data (i32.const 20224) "History\00")
  (data (i32.const 20480) "Settings\00")
  (data (i32.const 20736) "Activity\00")

  (data (i32.const 21248) "Send\00")
  (data (i32.const 21504) "Stop\00")
  (data (i32.const 21760) "Saved\00")
  (data (i32.const 22016) "Saving...\00")
  (data (i32.const 22272) "Unsaved - export required\00")
  (data (i32.const 22528) "Running revision \00")
  (data (i32.const 22784) "New workspace\00")
  (data (i32.const 23040) "Rename\00")
  (data (i32.const 23296) "Export\00")
  (data (i32.const 23552) "Import\00")
  (data (i32.const 23808) "Recovery\00")
  (data (i32.const 24064) "Check\00")
  (data (i32.const 24320) "Restart\00")
  (data (i32.const 24576) "Undo last change\00")
  (data (i32.const 24832) "menu\00")
  (data (i32.const 25088) "root\00")
  (data (i32.const 25344) "toolbar\00")
  (data (i32.const 25600) "run\00")
  (data (i32.const 25856) "view\00")
  (data (i32.const 26112) "edit\00")
  (data (i32.const 26368) "agent\00")
  (data (i32.const 26624) "more\00")
  (data (i32.const 26880) "ws\00")
  (data (i32.const 27136) "mode-view\00")
  (data (i32.const 27392) "mode-edit\00")
  (data (i32.const 27648) "mode-agent\00")
  (data (i32.const 27904) "agent-open\00")
  (data (i32.const 28160) "main\00")


  (data (i32.const 28928) "counter\00")
  (data (i32.const 29184) "row\00")
  (data (i32.const 29440) "muted\00")

  (data (i32.const 29952) "editor\00")
  (data (i32.const 30208) "find-input\00")
  (data (i32.const 30464) "panel\00")
  (data (i32.const 30720) "diag-panel\00")
  (data (i32.const 30976) "agent-panel\00")
  (data (i32.const 31232) "agent-head\00")
  (data (i32.const 31488) "transcript\00")
  (data (i32.const 31744) "line\00")
  (data (i32.const 32000) "composer\00")
  (data (i32.const 32256) "composer-box\00")
  (data (i32.const 32512) "send\00")
  (data (i32.const 32768) "foot\00")
  (data (i32.const 33024) "status\00")

  (data (i32.const 33536) "menu-item\00")
  (data (i32.const 33792) "empty\00")

  (data (i32.const 34304) "draft-source\00")
  (data (i32.const 34560) "agent-composer\00")

  (data (i32.const 35072) "history-list\00")
  (data (i32.const 35328) "connections\00")
  (data (i32.const 35584) "inc\00")
  (data (i32.const 35840) "reset\00")
  (data (i32.const 36096) "find\00")
  (data (i32.const 36352) "editor\00")
  (data (i32.const 36608) "diag\00")
  (data (i32.const 36864) "agent-list\00")
  (data (i32.const 37120) "lines\00")
  (data (i32.const 37376) "composer\00")
  (data (i32.const 37632) "status\00")
  (data (i32.const 37888) "rev\00")
  (data (i32.const 38144) "Close\00")
  (data (i32.const 38400) "restore:\00")
  (data (i32.const 38656) "diff:\00")
  (data (i32.const 38912) "connect:\00")
  (data (i32.const 39168) "diag:\00")
  (data (i32.const 39424) "run_draft\00")
  (data (i32.const 39680) "check_draft\00")
  (data (i32.const 39936) "source_search\00")
  (data (i32.const 40192) "agent_turn\00")
  (data (i32.const 40448) "agent_cancel\00")
  (data (i32.const 40704) "agent_tool\00")
  (data (i32.const 40960) "agent_resume\00")
  (data (i32.const 41216) "new_workspace\00")
  (data (i32.const 41472) "rename_workspace\00")
  (data (i32.const 41728) "export_workspace\00")
  (data (i32.const 41984) "import_workspace\00")
  (data (i32.const 42240) "history_list\00")
  (data (i32.const 42496) "history_restore\00")
  (data (i32.const 42752) "open_settings\00")
  (data (i32.const 43008) "activity_clear\00")
  (data (i32.const 43520) "activity_list\00")
  (data (i32.const 48384) "host.activity\00")
  (data (i32.const 84512) "Clear\00")
  (data (i32.const 84640) "clear-activity\00")
  (data (i32.const 85376) "activity-line\00")
  (data (i32.const 85632) "activity-empty\00")
  (data (i32.const 85888) "activity-panel-title\00")
  (data (i32.const 86144) "agent-activity\00")
  (data (i32.const 86656) "Import failed: \00")
  (data (i32.const 86912) "close-agent\00")
  (data (i32.const 87040) "revision\00")
  (data (i32.const 87168) "Committed revision \00")
  (data (i32.const 87296) "menu-backdrop\00")
  (data (i32.const 87424) "autoScroll\00")
  (data (i32.const 87680) "panel-backdrop\00")
  (data (i32.const 87936) "Connect a model in Settings to use the agent.\00")
  (data (i32.const 88192) "agent-hint\00")
  (data (i32.const 88448) "Model: default\00")
  (data (i32.const 43264) "recover\00")

  (data (i32.const 43776) "source_commit\00")
  (data (i32.const 44032) "history_diff\00")
  (data (i32.const 44288) "agent.count\00")
  (data (i32.const 44544) "agent.line.\00")
  (data (i32.const 44800) "ui.mode\00")
  (data (i32.const 45056) "ui.agentOpen\00")
  (data (i32.const 45312) "app.counter\00")
  (data (i32.const 45568) "host.history\00")
  (data (i32.const 45824) "host.connections\00")
  (data (i32.const 46080) "host.diagnostics\00")
  (data (i32.const 46336) "agent.session\00")
  (data (i32.const 46592) "agent.status\00")
  (data (i32.const 46848) "agent.activity\00")
  (data (i32.const 47104) "agent.connection\00")
  (data (i32.const 47360) "agent.model\00")
  (data (i32.const 47616) "agent.callindex\00")
  (data (i32.const 47872) "ui.find\00")
  (data (i32.const 48128) "host.recovery\00")
  (data (i32.const 13216) "host.workspaces\00")
  (data (i32.const 13232) "index\00")
  (data (i32.const 39296) "switch:\00")
  (data (i32.const 44352) "switch_workspace\00")

  (data (i32.const 48640) "TEXT\t\00")
  (data (i32.const 48896) "ACTIVITY\t\00")

  (data (i32.const 49408) "REASON\t\00")
  (data (i32.const 49664) "view\00")
  (data (i32.const 49920) "edit\00")
  (data (i32.const 50176) "agent\00")
  (data (i32.const 50432) "idle\00")
  (data (i32.const 50688) "tools\00")
  (data (i32.const 50944) "requesting\00")
  (data (i32.const 51200) "error\00")
  (data (i32.const 51456) "You: \00")
  (data (i32.const 51712) "Agent: \00")

  (data (i32.const 52224) "Build passed\00")
  (data (i32.const 52480) "Running\00")

  (data (i32.const 52992) "Restored revision \00")
  (data (i32.const 53248) "No connection configured\00")
  (data (i32.const 53504) "Agent paused\00")

  (data (i32.const 54016) "Working...\00")

  (data (i32.const 54528) "ctrl+enter\00")
  (data (i32.const 54784) "ctrl+s\00")
  (data (i32.const 55040) "ctrl+f\00")
  (data (i32.const 55296) "escape\00")
  (data (i32.const 55552) "click\00")
  (data (i32.const 55808) "input\00")
  (data (i32.const 56000) "project-toggle\00")
  (data (i32.const 56015) "Files\00")
  (data (i32.const 56021) "project-panel\00")
  (data (i32.const 56035) "project-file\00")
  (data (i32.const 56048) "project-name\00")
  (data (i32.const 56061) "host.projectSelected\00")
  (data (i32.const 56082) "host.projectFiles\00")
  (data (i32.const 56100) "host.projectBinary\00")
  (data (i32.const 56119) "host.projectHasNext\00")
  (data (i32.const 56139) "host.projectHasPrevious\00")
  (data (i32.const 56163) "host.projectPath\00")
  (data (i32.const 56180) "host.projectDestination\00")
  (data (i32.const 56204) "host.projectBranchInput\00")
  (data (i32.const 56228) "host.projectBranch\00")
  (data (i32.const 56247) "host.projectBranches\00")
  (data (i32.const 56268) "host.projectError\00")
  (data (i32.const 56286) "project-path\00")
  (data (i32.const 56299) "New file path\00")
  (data (i32.const 56313) "project-destination\00")
  (data (i32.const 56333) "New path\00")
  (data (i32.const 56342) "project-branch-input\00")
  (data (i32.const 56363) "Branch name\00")
  (data (i32.const 56375) "Binary file\00")
  (data (i32.const 56387) "project_open\00")
  (data (i32.const 56400) "project_next\00")
  (data (i32.const 56413) "project_previous\00")
  (data (i32.const 56430) "project_create\00")
  (data (i32.const 56445) "project_move\00")
  (data (i32.const 56458) "project_delete\00")
  (data (i32.const 56473) "project_branch_create\00")
  (data (i32.const 56495) "project_branch_checkout\00")
  (data (i32.const 56519) "Next files\00")
  (data (i32.const 56530) "Previous files\00")
  (data (i32.const 56545) "Create file\00")
  (data (i32.const 56557) "Move file\00")
  (data (i32.const 56567) "Delete file\00")
  (data (i32.const 56579) "Create branch\00")
  (data (i32.const 56593) "Switch branch\00")
  (data (i32.const 56607) "project-panel\00")
  (data (i32.const 56621) "project-files\00")
  (data (i32.const 56635) "Commit\00")
  (data (i32.const 56642) "project-paths\00")
  (data (i32.const 56656) "project-branches-row\00")
  (data (i32.const 56698) "project-branch-label\00")
  (data (i32.const 56719) "project-branch-names\00")
  (data (i32.const 56754) "app/app.wat\00")
  (data (i32.const 56766) "project-file-\00")
  (data (i32.const 56780) "project-entry\00")
  (data (i32.const 56816) "project_import\00")
  (data (i32.const 56840) "project_download\00")
  (data (i32.const 56864) "project_agent_mode\00")
  (data (i32.const 56896) "Import file\00")
  (data (i32.const 56920) "Download file\00")
  (data (i32.const 56944) "Agent edits: current branch\00")
  (data (i32.const 56976) "Agent edits: new branch\00")
  (data (i32.const 57008) "host.projectAgentDirect\00")
  (data (i32.const 57040) "project_tests\00")
  (data (i32.const 57060) "Run tests\00")
  (data (i32.const 57080) "host.projectHasManifest\00")
  (data (i32.const 57112) "project_branch_delete\00")
  (data (i32.const 57136) "Delete branch\00")







  (data (i32.const 57856) "doc\00")
  (data (i32.const 58112) "text\00")
  (data (i32.const 58368) "width\00")
  (data (i32.const 58624) "line\00")
  (data (i32.const 58880) "column\00")
  (data (i32.const 59136) "value\00")


  (data (i32.const 59904) "payloadHandle\00")
  (data (i32.const 60160) "workspaceCounter\00")





  (data (i32.const 61696) "start\00")
  (data (i32.const 61952) "end\00")


  (data (i32.const 62720) "selectionLine\00")
  (data (i32.const 62976) "selectionColumn\00")

  (data (i32.const 63488) "activeRevision\00")
  (data (i32.const 63744) "sessionId\00")
  (data (i32.const 64000) "op\00")
  (data (i32.const 64256) "source\00")
  (data (i32.const 64512) "composer\00")
  (data (i32.const 64768) "find\00")

  (data (i32.const 65280) "Describe a change...\00")
  (data (i32.const 65536) "No activity yet\00")
  (data (i32.const 65792) "Restore source and data\00")






  (data (i32.const 67584) "btn\00")
  (data (i32.const 67840) "btn primary\00")
  (data (i32.const 68096) "btn danger\00")


  (data (i32.const 68864) "bar\00")


  (data (i32.const 69632) "bar-spacer\00")


  (data (i32.const 70400) "activity-row\00")
  (data (i32.const 70656) "diag-row\00")


  (data (i32.const 71424) "history-row\00")
  (data (i32.const 71680) "conn-row\00")
  (data (i32.const 71936) "app-title\00")


  (data (i32.const 72704) "column\00")




  (data (i32.const 73984) "card\00")
  (data (i32.const 74240) "recovery-banner\00")
  (data (i32.const 74752) "soft-wrap\00")

  (data (i32.const 75264) "source-label\00")

  (data (i32.const 75776) "line-col\00")

  (data (i32.const 76288) "warning\00")


  (data (i32.const 77056) "placeholder\00")
  (data (i32.const 77312) "aria-label\00")

  (data (i32.const 77824) "type\00")
  (data (i32.const 78080) "disabled\00")
  (data (i32.const 78336) "valueBuffer\00")
  (data (i32.const 78592) "sourceRange\00")
  (data (i32.const 78848) "name\00")
  (data (i32.const 79104) "counter\00")


  (data (i32.const 79872) "composer-send\00")
  (data (i32.const 80128) "composer-stop\00")
  (data (i32.const 80384) "activity\00")
  (data (i32.const 80640) "settings\00")
  (data (i32.const 80896) "soft-wrap\00")
  (data (i32.const 81152) "new\00")
  (data (i32.const 81408) "rename\00")
  (data (i32.const 81664) "export\00")
  (data (i32.const 81920) "import\00")
  (data (i32.const 82176) "open-history\00")
  (data (i32.const 82432) "open-recovery\00")
  (data (i32.const 82688) "check\00")
  (data (i32.const 82944) "restart\00")
  (data (i32.const 83200) "undo\00")
  (data (i32.const 83456) "restore-data\00")

  (data (i32.const 83968) "close-panel\00")
  (data (i32.const 84224) "recover-boot\00")
  (data (i32.const 84480) "saved\00")
  (data (i32.const 84736) "saving\00")
  (data (i32.const 84992) "unsaved\00")
  (data (i32.const 85248) "true\00")
  (data (i32.const 85504) "false\00")
  (data (i32.const 85760) "\00")
  (data (i32.const 86016) "viewCounter\00")
  (data (i32.const 86272) "root\00")
  (data (i32.const 86528) "styles\00")
  (data (i32.const 86784) "shortcuts\00")


  (data (i32.const 87552) "children\00")
  (data (i32.const 87808) "attrs\00")
  (data (i32.const 88064) "class\00")
  (data (i32.const 88320) "host.workspace\00")
  (data $s_app_note (i32.const 88576) "The whole interface is emitted by app.wat. Change this source to change the workbench and the app.\00")
  (data (i32.const 88832) "ui.softWrap\00")
  (data (i32.const 89088) "id\00")
  (data (i32.const 89344) "tag\00")
  (data (i32.const 89600) "div\00")
  (data (i32.const 89856) "button\00")
  (data (i32.const 90112) "span\00")
  (data (i32.const 90368) "main\00")
  (data (i32.const 90624) "header\00")
  (data (i32.const 90880) "section\00")
  (data (i32.const 91136) "textarea\00")
  (data (i32.const 91392) "input\00")
  (data (i32.const 91648) "h1\00")
  (data (i32.const 91904) "p\00")
  (data (i32.const 92160) "footer\00")





  (data (i32.const 93696) "pre\00")

  (data (i32.const 94208) "dialog\00")



  (data (i32.const 95232) "props\00")
  (data (i32.const 95488) "events\00")
  (data (i32.const 95744) "btn btn-brand\00")
  (data (i32.const 96000) "btn btn-seg\00")
  (data (i32.const 96256) "btn btn-seg on\00")
  (data (i32.const 96512) "btn btn-agent\00")
  (data (i32.const 96768) "pane app-card\00")
  (data (i32.const 97024) "pane editor-wrap\00")

  (data (i32.const 11800) "fromRevision\00")
  (data (i32.const 11816) "toRevision\00")
  (data (i32.const 11840) "Restore\00")
  (data (i32.const 11904) "Diff\00")
  (data (i32.const 11968) "host.diff\00")
  (data (i32.const 12032) "Save\00")
  (data (i32.const 12096) "Cancel\00")
  (data (i32.const 12160) "ui.dialog\00")
  (data (i32.const 12224) "rename-dialog\00")
  (data (i32.const 12288) "rename-input\00")
  (data (i32.const 12352) "rename-save\00")
  (data (i32.const 12416) "rename-cancel\00")
  (data (i32.const 12480) "workspace-name\00")
  (data (i32.const 12500) "open\00")
  (data (i32.const 12608) "readOnly\00")
  (data (i32.const 12624) "host.readOnly\00")
  (data (i32.const 12640) "Read only\00")
  (data (i32.const 12656) "immediate\00")
  (data (i32.const 12736) "stop\00")
  (data (i32.const 12752) "cancel\00")
  (data (i32.const 97536) "main\00")
  (data (i32.const 97792) "app-title\00")
  (data (i32.const 97856) "counter-row\00")
  (data (i32.const 97920) "app-note\00")
  (data (i32.const 97984) "Ln \00")
  (data (i32.const 12672) "tools\00")
  (data (i32.const 12800) "continue\00")
  (data (i32.const 12832) "complete\00")
  (data (i32.const 12864) "Soft wrap\00")
  (data (i32.const 12896) "Compact view\00")
  (data (i32.const 12912) "compact\00")
  (data (i32.const 12928) "connectionId\00")
  (data (i32.const 13056) "model\00")
  (data (i32.const 13184) "dataPolicy\00")
  (data (i32.const 13248) "query\00")
  (data (i32.const 13260) "sourceRevision\00")

  (data (i32.const 11000) "input\00")
  (data (i32.const 11072) "preserve-data\00")
  (data (i32.const 11200) "restore-checkpoint\00")
  (data (i32.const 11456) "host.status\00")
  (data (i32.const 11520) "panel\00")
  (data (i32.const 11584) "panel-title\00")
  (data (i32.const 11648) "panel-body\00")
  (data (i32.const 11712) "panel-close\00")
  (data (i32.const 11776) "agent-close\00")
  (data (i32.const 13292) "callId\00")
  (data (i32.const 13304) "args\00")
  (data (i32.const 120000) "Provider\00")
  (data (i32.const 120128) "API key\00")
  (data (i32.const 120256) "Connect\00")
  (data (i32.const 120384) "Connected\00")
  (data (i32.const 120512) "Connection failed\00")
  (data (i32.const 120640) "Paste API key\00")
  (data (i32.const 120768) "secret-input\00")
  (data (i32.const 120896) "password\00")
  (data (i32.const 121024) "api-key-input\00")
  (data (i32.const 121152) "connect-provider\00")
  (data (i32.const 121280) "provider\00")
  (data (i32.const 121408) "provider:\00")
  (data (i32.const 121536) "provider\00")
  (data (i32.const 121664) "OpenAI\00")
  (data (i32.const 121792) "OpenRouter\00")
  (data (i32.const 121920) "Groq\00")
  (data (i32.const 122048) "DeepSeek\00")
  (data (i32.const 122176) "xAI\00")
  (data (i32.const 122304) "Mistral\00")
  (data (i32.const 122432) "Ollama\00")
  (data (i32.const 122560) "openai\00")
  (data (i32.const 122688) "openrouter\00")
  (data (i32.const 122816) "groq\00")
  (data (i32.const 122944) "deepseek\00")
  (data (i32.const 123072) "xai\00")
  (data (i32.const 123200) "mistral\00")
  (data (i32.const 123328) "ollama\00")
  (data (i32.const 123456) "provider-row\00")
  (data (i32.const 123584) "provider-label\00")
  (data (i32.const 123712) "api-key-label\00")
  (data (i32.const 123840) "agent_connection\00")
  (data (i32.const 123968) "connect-row\00")
  (data (i32.const 124096) "error\00")
  (data (i32.const 124224) "connect-status\00")
  (data (i32.const 124352) "ui.connectStatus\00")
  (data (i32.const 124480) "OpenCode\00")
  (data (i32.const 124608) "opencode\00")
  (data (i32.const 124736) "OpenCode Go\00")
  (data (i32.const 124864) "opencode-go\00")
  (data (i32.const 124992) "host.models\00")
  (data (i32.const 125120) "Models\00")
  (data (i32.const 125248) "models-label\00")
  (data (i32.const 125376) "models-row\00")
  (data (i32.const 125504) "model:\00")
  (data (i32.const 125632) "model\00")
  (data (i32.const 125760) " · \00")
  (data (i32.const 125888) "Model: \00")
  (data (i32.const 126016) "active-model\00")
  (data (i32.const 126144) "Ollama Cloud\00")
  (data (i32.const 126272) "ollama-cloud\00")
  (data (i32.const 127000) "menu menu-right\00")
  (data (i32.const 127200) "status-dot\00")
  (data (i32.const 127300) "status-dot warn\00")
  (data (i32.const 127400) "status-dot muted\00")
  (data (i32.const 127500) "cancelled\00")
  (data (i32.const 128000) "title\00")
  (data (i32.const 128016) "host.startupFailed\00")
  (data (i32.const 128048) "{\"id\":\"startup-recovery\",\"tag\":\"a\",\"attrs\":{\"class\":\"btn\",\"href\":\"?recover=1\"},\"text\":\"Open recovery\"}\00")
  (data (i32.const 128224) "The workspace could not start\00")
  (data (i32.const 128272) "Open recovery to load the last known-good WebAssembly revision. Technical details are in the browser console.\00")
  (data (i32.const 128400) "workbench startup-failure\00")
  (data (i32.const 128432) ",\"focusScope\":{\"id\":\"menu\"}\00")
  (data (i32.const 128480) ",\"focusScope\":{\"id\":\"panel\",\"initial\":\"panel-body\"}\00")
  (data (i32.const 128544) ",\"focusTarget\":{\"id\":\"find\",\"select\":true}\00")
  (data (i32.const 128608) "event\00")
  (data (i32.const 128624) "keydown\00")
  (data (i32.const 128640) "Send\00")
  (data (i32.const 128656) "find\00")
  ;; Reserve space for an editable title before the stylesheet at 131072.
  (data $s_ui_title (i32.const 130048) "Wasm Workbench\00")
  (data (i32.const 129016) "{\"id\":\"project-error\",\"tag\":\"div\",\"attrs\":{\"class\":\"project-status\",\"role\":\"status\"},\"text\":\00")

  ;; Application functions

  ;; ---------------------------------------------------------------------------
  ;; Allocation and byte/string primitives
  ;; ---------------------------------------------------------------------------
  (func $app_alloc (export "app_alloc") (param $n i32) (result i32)
    (local $p i32) (local $end i32) (local $current i32) (local $pages i32)
    (local.set $p (global.get $heap))
    (if (i32.gt_u (local.get $n) (i32.sub (i32.const 67108864) (local.get $p)))
      (then (return (i32.const 0))))
    (if (i32.eqz (local.get $n)) (then (return (i32.const 0))))
    (local.set $end (i32.and
      (i32.add (i32.add (local.get $p) (local.get $n)) (i32.const 7))
      (i32.const -8)))
    (local.set $current (i32.mul (memory.size) (i32.const 65536)))
    (if (i32.gt_u (local.get $end) (local.get $current))
      (then
        (local.set $pages (i32.div_u
          (i32.add (i32.sub (local.get $end) (local.get $current)) (i32.const 65535))
          (i32.const 65536)))
        (if (i32.eq (memory.grow (local.get $pages)) (i32.const -1))
          (then (return (i32.const 0))))))
    (global.set $heap (local.get $end))
    (local.get $p))

  (func $app_free (export "app_free") (param i32 i32))

  (func $strlen (param $p i32) (result i32)
    (local $i i32)
    (loop $loop
      (if (i32.eqz (i32.load8_u (i32.add (local.get $p) (local.get $i))))
        (then (return (local.get $i))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $loop))
    (local.get $i))

  ;; The stylesheet starts on an eight-byte boundary. Scan full words so the
  ;; render path can find its terminator without a byte-at-a-time loop.
  (func $stylesheet_len (result i32)
    (local $offset i32) (local $word i64) (local $zero_bytes i64)
    (loop $scan
      (local.set $word (i64.load (i32.add (i32.const 131072) (local.get $offset))))
      (local.set $zero_bytes
        (i64.and (i64.and (i64.sub (local.get $word) (i64.const 0x0101010101010101))
                          (i64.xor (local.get $word) (i64.const -1)))
                 (i64.const 0x8080808080808080)))
      (if (i64.ne (local.get $zero_bytes) (i64.const 0))
        (then (return (i32.add (local.get $offset) (i32.shr_u (i32.wrap_i64 (i64.ctz (local.get $zero_bytes))) (i32.const 3))))))
      (local.set $offset (i32.add (local.get $offset) (i32.const 8)))
      (br $scan))
    (unreachable))

  (func $streq (param $a i32) (param $an i32) (param $b i32) (param $bn i32) (result i32)
    (local $i i32)
    (if (i32.ne (local.get $an) (local.get $bn)) (then (return (i32.const 0))))
    (loop $loop
      (if (i32.ge_u (local.get $i) (local.get $an)) (then (return (i32.const 1))))
      (if (i32.ne
            (i32.load8_u (i32.add (local.get $a) (local.get $i)))
            (i32.load8_u (i32.add (local.get $b) (local.get $i))))
        (then (return (i32.const 0))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $loop))
    (i32.const 1))

  (func $str_cstr_eq (param $p i32) (param $n i32) (param $c i32) (result i32)
    (call $streq (local.get $p) (local.get $n) (local.get $c) (call $strlen (local.get $c))))

  (func $starts_with (param $p i32) (param $n i32) (param $prefix i32) (result i32)
    (local $pl i32) (local $i i32)
    (local.set $pl (call $strlen (local.get $prefix)))
    (if (i32.lt_u (local.get $n) (local.get $pl)) (then (return (i32.const 0))))
    (loop $loop
      (if (i32.ge_u (local.get $i) (local.get $pl)) (then (return (i32.const 1))))
      (if (i32.ne
            (i32.load8_u (i32.add (local.get $p) (local.get $i)))
            (i32.load8_u (i32.add (local.get $prefix) (local.get $i))))
        (then (return (i32.const 0))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $loop))
    (i32.const 0))


  (func $copy_cstr (param $dest i32) (param $src i32) (result i32)
    (local $n i32)
    (local.set $n (call $strlen (local.get $src)))
    (memory.copy (local.get $dest) (local.get $src) (local.get $n))
    (i32.store8 (i32.add (local.get $dest) (local.get $n)) (i32.const 0))
    (local.get $n))

  (func $write_u32 (param $dest i32) (param $v i32) (result i32)
    (local $n i32)
    (if (i32.eqz (local.get $v))
      (then (i32.store8 (local.get $dest) (i32.const 48)) (return (i32.const 1))))
    (local.set $n (i32.const 0))
    (loop $loop
      (i32.store8 (i32.add (i32.const 102000) (local.get $n))
        (i32.add (i32.rem_u (local.get $v) (i32.const 10)) (i32.const 48)))
      (local.set $n (i32.add (local.get $n) (i32.const 1)))
      (local.set $v (i32.div_u (local.get $v) (i32.const 10)))
      (br_if $loop (i32.gt_u (local.get $v) (i32.const 0))))
    (local.set $v (local.get $n))
    (loop $copy
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (i32.store8 (i32.add (local.get $dest) (local.get $n))
        (i32.load8_u (i32.add (i32.const 102000) (i32.sub (local.get $v) (i32.add (local.get $n) (i32.const 1))))))
      (br_if $copy (i32.gt_u (local.get $n) (i32.const 0))))
    (local.get $v))

  ;; ---------------------------------------------------------------------------
  ;; Desired-view output builder
  ;; ---------------------------------------------------------------------------
  ;; Event-local builders grow geometrically. Reuse the current allocation in
  ;; place when it is at the arena tip, otherwise keep earlier pointers valid.
  (func $grow_builder (param $ptr i32) (param $len i32) (param $capacity i32)
    (param $required i32) (param $limit i32) (result i32 i32)
    (local $next i32) (local $dest i32) (local $at_tip i32)
    (if (i32.gt_u (local.get $required) (local.get $limit)) (then (unreachable)))
    (local.set $next (i32.shl (local.get $capacity) (i32.const 1)))
    (if (i32.lt_u (local.get $next) (local.get $required))
      (then (local.set $next (local.get $required))))
    (local.set $next (i32.and (i32.add (local.get $next) (i32.const 7)) (i32.const -8)))
    (if (i32.gt_u (local.get $next) (local.get $limit))
      (then (local.set $next (local.get $limit))))
    (local.set $at_tip (i32.eq (i32.add (local.get $ptr) (local.get $capacity)) (global.get $heap)))
    (local.set $dest (call $app_alloc
      (i32.sub (local.get $next) (select (local.get $capacity) (i32.const 0) (local.get $at_tip)))))
    (if (i32.eqz (local.get $dest)) (then (unreachable)))
    (if (local.get $at_tip)
      (then (local.set $dest (local.get $ptr)))
      (else (memory.copy (local.get $dest) (local.get $ptr) (local.get $len))))
    (local.get $next)
    (local.get $dest))

  (func $out_reserve (param $required i32)
    (if (i32.gt_u (local.get $required) (global.get $out_capacity))
      (then
        (call $grow_builder (global.get $out_ptr) (global.get $out_len) (global.get $out_capacity)
          (local.get $required) (i32.const 1048576))
        (global.set $out_ptr)
        (global.set $out_capacity))))

  (func $out_reset
    (global.set $out_len (i32.const 0)))

  (func $out_byte (param $b i32)
    (if (i32.eq (global.get $out_len) (global.get $out_capacity))
      (then
        (if (i32.eq (global.get $out_len) (i32.const 1048576)) (then (return)))
        (call $out_reserve (i32.add (global.get $out_len) (i32.const 1)))))
    (i32.store8 (i32.add (global.get $out_ptr) (global.get $out_len)) (local.get $b))
    (global.set $out_len (i32.add (global.get $out_len) (i32.const 1))))

  (func $out_str (param $p i32) (param $n i32)
    (if (i32.ge_u (global.get $out_len) (i32.const 1048576)) (then (return)))
    (if (i32.gt_u (local.get $n) (i32.sub (i32.const 1048576) (global.get $out_len)))
      (then (local.set $n (i32.sub (i32.const 1048576) (global.get $out_len)))))
    (call $out_reserve (i32.add (global.get $out_len) (local.get $n)))
    (memory.copy
      (i32.add (global.get $out_ptr) (global.get $out_len))
      (local.get $p)
      (local.get $n))
    (global.set $out_len (i32.add (global.get $out_len) (local.get $n))))

  (func $out_cstr (param $p i32)
    (call $out_str (local.get $p) (call $strlen (local.get $p))))

  (func $out_u32 (param $v i32)
    (local $n i32)
    (local.set $n (i32.const 0))
    (if (i32.eqz (local.get $v))
      (then (call $out_byte (i32.const 48)) (return)))
    (loop $digits
      (i32.store8 (i32.add (i32.const 102000) (local.get $n))
        (i32.add (i32.rem_u (local.get $v) (i32.const 10)) (i32.const 48)))
      (local.set $n (i32.add (local.get $n) (i32.const 1)))
      (local.set $v (i32.div_u (local.get $v) (i32.const 10)))
      (br_if $digits (i32.gt_u (local.get $v) (i32.const 0))))
    (loop $copy
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (call $out_byte (i32.load8_u (i32.add (i32.const 102000) (local.get $n))))
      (br_if $copy (i32.gt_u (local.get $n) (i32.const 0)))))

  (func $out_i32 (param $v i32)
    (if (i32.lt_s (local.get $v) (i32.const 0))
      (then
        (call $out_byte (i32.const 45))
        (local.set $v (i32.sub (i32.const 0) (local.get $v)))))
    (call $out_u32 (local.get $v)))

  (func $out_json (param $p i32) (param $n i32)
    (local $i i32) (local $run i32) (local $b i32) (local $hi i32) (local $lo i32)
    (call $out_byte (i32.const 34))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $b (i32.load8_u (i32.add (local.get $p) (local.get $i))))
        (if (i32.or (i32.lt_u (local.get $b) (i32.const 32))
                    (i32.or (i32.eq (local.get $b) (i32.const 34)) (i32.eq (local.get $b) (i32.const 92))))
          (then
            (if (i32.gt_u (local.get $i) (local.get $run))
              (then (call $out_str (i32.add (local.get $p) (local.get $run)) (i32.sub (local.get $i) (local.get $run)))))
            (call $out_byte (i32.const 92))
            (if (i32.lt_u (local.get $b) (i32.const 32))
              (then
                (call $out_byte (i32.const 117))
                (call $out_byte (i32.const 48))
                (call $out_byte (i32.const 48))
                (local.set $hi (i32.shr_u (local.get $b) (i32.const 4)))
                (local.set $lo (i32.and (local.get $b) (i32.const 15)))
                (call $out_byte (i32.add (local.get $hi) (select (i32.const 87) (i32.const 48) (i32.gt_u (local.get $hi) (i32.const 9)))))
                (call $out_byte (i32.add (local.get $lo) (select (i32.const 87) (i32.const 48) (i32.gt_u (local.get $lo) (i32.const 9))))))
              (else (call $out_byte (local.get $b))))
            (local.set $run (i32.add (local.get $i) (i32.const 1)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (if (i32.gt_u (local.get $n) (local.get $run))
      (then (call $out_str (i32.add (local.get $p) (local.get $run)) (i32.sub (local.get $n) (local.get $run)))))
    (call $out_byte (i32.const 34)))

  (func $out_key (param $p i32)
    (call $out_byte (i32.const 34))
    (call $out_cstr (local.get $p))
    (call $out_byte (i32.const 34))
    (call $out_byte (i32.const 58)))

  ;; ---------------------------------------------------------------------------
  ;; Small JSON/state/request builder
  ;; ---------------------------------------------------------------------------
  (func $sb_reset (global.set $sb_len (i32.const 0)))

  (func $sb_reserve (param $required i32)
    (if (i32.gt_u (local.get $required) (global.get $sb_capacity))
      (then
        (call $grow_builder (global.get $sb_base) (global.get $sb_len) (global.get $sb_capacity)
          (local.get $required) (i32.const 20971520))
        (global.set $sb_base)
        (global.set $sb_capacity))))

  (func $sb_byte (param $b i32)
    (if (i32.eq (global.get $sb_len) (global.get $sb_capacity))
      (then (call $sb_reserve (i32.add (global.get $sb_len) (i32.const 1)))))
    (i32.store8 (i32.add (global.get $sb_base) (global.get $sb_len)) (local.get $b))
    (global.set $sb_len (i32.add (global.get $sb_len) (i32.const 1))))

  (func $sb_str (param $p i32) (param $n i32)
    (call $sb_reserve (i32.add (global.get $sb_len) (local.get $n)))
    (memory.copy (i32.add (global.get $sb_base) (global.get $sb_len)) (local.get $p) (local.get $n))
    (global.set $sb_len (i32.add (global.get $sb_len) (local.get $n))))

  (func $sb_cstr (param $p i32)
    (call $sb_str (local.get $p) (call $strlen (local.get $p))))

  (func $sb_u32 (param $v i32)
    (local $n i32)
    ;; write_u32 uses 102000..102009 to collect digits in reverse.
    (local.set $n (call $write_u32 (i32.const 102016) (local.get $v)))
    (call $sb_str (i32.const 102016) (local.get $n)))

  (func $sb_i32 (param $v i32)
    (if (i32.lt_s (local.get $v) (i32.const 0))
      (then (call $sb_byte (i32.const 45)) (local.set $v (i32.sub (i32.const 0) (local.get $v)))))
    (call $sb_u32 (local.get $v)))

  (func $sb_escape_json (param $p i32) (param $n i32)
    (local $i i32) (local $run i32) (local $b i32)
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $b (i32.load8_u (i32.add (local.get $p) (local.get $i))))
        (if (i32.or (i32.lt_u (local.get $b) (i32.const 32))
                    (i32.or (i32.eq (local.get $b) (i32.const 34)) (i32.eq (local.get $b) (i32.const 92))))
          (then
            (if (i32.gt_u (local.get $i) (local.get $run))
              (then (call $sb_str (i32.add (local.get $p) (local.get $run)) (i32.sub (local.get $i) (local.get $run)))))
            (block $escaped
              (if (i32.eq (local.get $b) (i32.const 10)) (then (local.set $b (i32.const 110)) (br $escaped)))
              (if (i32.eq (local.get $b) (i32.const 13)) (then (local.set $b (i32.const 114)) (br $escaped)))
              (if (i32.eq (local.get $b) (i32.const 9)) (then (local.set $b (i32.const 116)) (br $escaped))))
            (if (i32.lt_u (local.get $b) (i32.const 32))
              (then (local.set $b (i32.const 32)))
              (else (call $sb_byte (i32.const 92))))
            (call $sb_byte (local.get $b))
            (local.set $run (i32.add (local.get $i) (i32.const 1)))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (if (i32.gt_u (local.get $n) (local.get $run))
      (then (call $sb_str (i32.add (local.get $p) (local.get $run)) (i32.sub (local.get $n) (local.get $run))))))

  (func $sb_json_string (param $p i32) (param $n i32)
    (call $sb_byte (i32.const 34))
    (call $sb_escape_json (local.get $p) (local.get $n))
    (call $sb_byte (i32.const 34)))

  ;; ---------------------------------------------------------------------------
  ;; Canonical JSON parsing and typed state access
  ;; ---------------------------------------------------------------------------
  (func $json_find (param $p i32) (param $n i32) (param $key i32) (param $klen i32) (result i32)
    (local $i i32) (local $j i32) (local $k i32)
    (block $done
      (loop $loop
        (br_if $done (i32.gt_u (i32.add (local.get $i) (i32.add (local.get $klen) (i32.const 3))) (local.get $n)))
        (if (i32.and
              (i32.and
                (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 34))
                (i32.eq (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.add (local.get $klen) (i32.const 1))))) (i32.const 34)))
              (i32.eq
                (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.add (local.get $klen) (i32.const 2)))))
                (i32.const 58)))
          (then
            (local.set $k (i32.const 0))
            (block $mismatch
              (block $cmpdone
                (loop $cmp
                  (if (i32.ge_u (local.get $k) (local.get $klen))
                    (then (br $cmpdone)))
                  (if (i32.ne
                        (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.add (local.get $k) (i32.const 1)))))
                        (i32.load8_u (i32.add (local.get $key) (local.get $k))))
                    (then (br $mismatch)))
                  (local.set $k (i32.add (local.get $k) (i32.const 1)))
                  (br $cmp)))
              (local.set $j (i32.add (local.get $i) (i32.add (local.get $klen) (i32.const 3))))
              (block $spacedone
                (loop $space
                  (br_if $spacedone (i32.ge_u (local.get $j) (local.get $n)))
                  (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $j))) (i32.const 32))
                    (then (local.set $j (i32.add (local.get $j) (i32.const 1))) (br $space)))
                  (br $spacedone)))
              (return (i32.add (local.get $p) (local.get $j))))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (i32.const 0))

  (func $space_skip (param $p i32) (param $n i32) (param $i i32) (result i32)
    (loop $loop
      (if (i32.ge_u (local.get $i) (local.get $n)) (then (return (local.get $i))))
      (if (i32.eqz (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 32)))
        (then (return (local.get $i))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $loop))
    (local.get $i))

  (func $json_num_at (param $p i32) (param $n i32) (param $i i32) (result i32)
    (local $sign i32) (local $v i32) (local $b i32)
    (local.set $i (call $space_skip (local.get $p) (local.get $n) (local.get $i)))
    (if (i32.lt_u (local.get $i) (local.get $n))
      (then
        (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 45))
          (then (local.set $sign (i32.const -1)) (local.set $i (i32.add (local.get $i) (i32.const 1)))))))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $b (i32.load8_u (i32.add (local.get $p) (local.get $i))))
        (br_if $done (i32.lt_u (local.get $b) (i32.const 48)))
        (br_if $done (i32.gt_u (local.get $b) (i32.const 57)))
        (local.set $v (i32.add (i32.mul (local.get $v) (i32.const 10)) (i32.sub (local.get $b) (i32.const 48))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (if (i32.eqz (local.get $sign)) (then (local.set $sign (i32.const 1))))
    (i32.mul (local.get $v) (local.get $sign)))

  (func $json_int (param $p i32) (param $n i32) (param $key i32) (param $klen i32) (param $def i32) (result i32)
    (local $at i32)
    (local.set $at (call $json_find (local.get $p) (local.get $n) (local.get $key) (local.get $klen)))
    (if (i32.eqz (local.get $at)) (then (return (local.get $def))))
    (call $json_num_at (local.get $at) (i32.sub (i32.add (local.get $p) (local.get $n)) (local.get $at)) (i32.const 0)))

  (func $json_copy_str (param $p i32) (param $n i32) (param $key i32) (param $klen i32) (param $dest i32) (result i32)
    (local $at i32) (local $i i32) (local $b i32) (local $limit i32)
    (local.set $at (call $json_find (local.get $p) (local.get $n) (local.get $key) (local.get $klen)))
    (if (i32.eqz (local.get $at)) (then (i32.store8 (local.get $dest) (i32.const 0)) (return (i32.const 0))))
    (local.set $limit (i32.add (local.get $p) (local.get $n)))
    (local.set $at (call $space_skip (local.get $p) (local.get $n) (i32.sub (local.get $at) (local.get $p))))
    (local.set $at (i32.add (local.get $p) (local.get $at)))
    (if (i32.ge_u (local.get $at) (local.get $limit)) (then (return (i32.const 0))))
    (if (i32.ne (i32.load8_u (local.get $at)) (i32.const 34))
      (then (i32.store8 (local.get $dest) (i32.const 0)) (return (i32.const 0))))
    (local.set $at (i32.add (local.get $at) (i32.const 1)))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $at) (local.get $limit)))
        (local.set $b (i32.load8_u (local.get $at)))
        (if (i32.eq (local.get $b) (i32.const 34)) (then (br $done)))
        (if (i32.eq (local.get $b) (i32.const 92))
          (then
            (local.set $at (i32.add (local.get $at) (i32.const 1)))
            (br_if $done (i32.ge_u (local.get $at) (local.get $limit)))
            (local.set $b (i32.load8_u (local.get $at)))))
        (i32.store8 (i32.add (local.get $dest) (local.get $i)) (local.get $b))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (local.set $at (i32.add (local.get $at) (i32.const 1)))
        (br $loop)))
    (i32.store8 (i32.add (local.get $dest) (local.get $i)) (i32.const 0))
    (local.get $i))

  (func $state_fetch (param $kp i32) (param $kl i32) (result i32)
    (local $n i32) (local $p i32)
    (local.set $n (call $host_state_size (local.get $kp) (local.get $kl)))
    (if (i32.lt_s (local.get $n) (i32.const 0))
      (then (global.set $state_len (i32.const 0)) (return (i32.const 0))))
    (local.set $p (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
    (if (i32.eqz (local.get $p)) (then (global.set $state_len (i32.const 0)) (return (i32.const 0))))
    (local.set $n (call $host_state_read (local.get $kp) (local.get $kl) (local.get $p) (local.get $n)))
    (if (i32.lt_s (local.get $n) (i32.const 0))
      (then (global.set $state_len (i32.const 0)) (return (i32.const 0))))
    (global.set $state_len (local.get $n))
    (i32.store8 (i32.add (local.get $p) (local.get $n)) (i32.const 0))
    (local.get $p))

  (func $state_num (param $kp i32) (param $kl i32) (param $def i32) (result i32)
    (local $p i32)
    (local.set $p (call $state_fetch (local.get $kp) (local.get $kl)))
    (if (i32.eqz (local.get $p)) (then (return (local.get $def))))
    (call $json_num_at (local.get $p) (global.get $state_len) (i32.const 0)))

  (func $state_bool (param $kp i32) (param $kl i32) (param $def i32) (result i32)
    (local $p i32) (local $b i32)
    (local.set $p (call $state_fetch (local.get $kp) (local.get $kl)))
    (if (i32.eqz (local.get $p)) (then (return (local.get $def))))
    (local.set $b (i32.load8_u (local.get $p)))
    (if (i32.eq (local.get $b) (i32.const 116)) (then (return (i32.const 1))))
    (if (i32.eq (local.get $b) (i32.const 102)) (then (return (i32.const 0))))
    (if (i32.eq (local.get $b) (i32.const 48)) (then (return (i32.const 0))))
    (i32.const 1))

  (func $hex4 (param $p i32) (result i32)
    (local $i i32) (local $v i32) (local $b i32)
    (loop $loop
      (if (i32.ge_u (local.get $i) (i32.const 4)) (then (return (local.get $v))))
      (local.set $b (i32.load8_u (i32.add (local.get $p) (local.get $i))))
      (local.set $v (i32.mul (local.get $v) (i32.const 16)))
      (if (i32.and (i32.ge_u (local.get $b) (i32.const 48)) (i32.le_u (local.get $b) (i32.const 57)))
        (then (local.set $v (i32.add (local.get $v) (i32.sub (local.get $b) (i32.const 48)))))
        (else
          (if (i32.and (i32.ge_u (local.get $b) (i32.const 65)) (i32.le_u (local.get $b) (i32.const 70)))
            (then (local.set $v (i32.add (local.get $v) (i32.add (i32.sub (local.get $b) (i32.const 65)) (i32.const 10)))))
            (else
              (if (i32.and (i32.ge_u (local.get $b) (i32.const 97)) (i32.le_u (local.get $b) (i32.const 102)))
                (then (local.set $v (i32.add (local.get $v) (i32.add (i32.sub (local.get $b) (i32.const 97)) (i32.const 10))))))))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $loop))
    (local.get $v))

  (func $json_unescape (param $p i32) (param $n i32) (result i32)
    (local $i i32) (local $j i32) (local $b i32) (local $next i32) (local $cp i32)
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $b (i32.load8_u (i32.add (local.get $p) (local.get $i))))
        (if (i32.and (i32.eq (local.get $b) (i32.const 92)) (i32.lt_u (i32.add (local.get $i) (i32.const 1)) (local.get $n)))
          (then
            (local.set $next (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.const 1)))))
            (if (i32.eq (local.get $next) (i32.const 110))
              (then (local.set $b (i32.const 10)) (local.set $i (i32.add (local.get $i) (i32.const 2))))
              (else
                (if (i32.eq (local.get $next) (i32.const 114))
                  (then (local.set $b (i32.const 13)) (local.set $i (i32.add (local.get $i) (i32.const 2))))
                  (else
                    (if (i32.eq (local.get $next) (i32.const 116))
                      (then (local.set $b (i32.const 9)) (local.set $i (i32.add (local.get $i) (i32.const 2))))
                      (else
                        (if (i32.eq (local.get $next) (i32.const 117))
                          (then
                            (if (i32.le_u (i32.add (local.get $i) (i32.const 6)) (local.get $n))
                              (then
                                (local.set $cp (call $hex4 (i32.add (local.get $p) (i32.add (local.get $i) (i32.const 2)))))
                                (local.set $i (i32.add (local.get $i) (i32.const 6)))
                                (if (i32.lt_u (local.get $cp) (i32.const 128))
                                  (then (local.set $b (local.get $cp)))
                                  (else
                                    (if (i32.lt_u (local.get $cp) (i32.const 2048))
                                      (then
                                        (i32.store8 (i32.add (local.get $p) (local.get $j)) (i32.or (i32.const 192) (i32.shr_u (local.get $cp) (i32.const 6))))
                                        (local.set $j (i32.add (local.get $j) (i32.const 1)))
                                        (local.set $b (i32.or (i32.const 128) (i32.and (local.get $cp) (i32.const 63)))))
                                      (else
                                        (i32.store8 (i32.add (local.get $p) (local.get $j)) (i32.or (i32.const 224) (i32.shr_u (local.get $cp) (i32.const 12))))
                                        (i32.store8 (i32.add (local.get $p) (i32.add (local.get $j) (i32.const 1))) (i32.or (i32.const 128) (i32.and (i32.shr_u (local.get $cp) (i32.const 6)) (i32.const 63))))
                                        (local.set $j (i32.add (local.get $j) (i32.const 2)))
                                        (local.set $b (i32.or (i32.const 128) (i32.and (local.get $cp) (i32.const 63)))))))))
                              (else
                                (local.set $b (i32.const 63))
                                (local.set $i (i32.add (local.get $i) (i32.const 2))))))
                          (else
                            (local.set $b (local.get $next))
                            (local.set $i (i32.add (local.get $i) (i32.const 2))))))))))))
        (else (local.set $i (i32.add (local.get $i) (i32.const 1)))))
        (i32.store8 (i32.add (local.get $p) (local.get $j)) (local.get $b))
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $loop)))
    (local.get $j))

  (func $state_str (param $kp i32) (param $kl i32) (param $def i32) (param $defn i32) (result i32)
    (local $p i32) (local $n i32)
    (local.set $p (call $state_fetch (local.get $kp) (local.get $kl)))
    (if (i32.eqz (local.get $p))
      (then (global.set $str_len (local.get $defn)) (return (local.get $def))))
    (if (i32.and
          (i32.ge_u (global.get $state_len) (i32.const 2))
          (i32.eq (i32.load8_u (local.get $p)) (i32.const 34)))
      (then
        (local.set $n (call $json_unescape (i32.add (local.get $p) (i32.const 1)) (i32.sub (global.get $state_len) (i32.const 2))))
        (global.set $str_len (local.get $n))
        (return (i32.add (local.get $p) (i32.const 1)))))
    (global.set $str_len (global.get $state_len))
    (local.get $p))

  (func $set_num_state (param $kp i32) (param $kl i32) (param $v i32)
    (call $sb_reset)
    (call $sb_i32 (local.get $v))
    (drop (call $host_state_write (local.get $kp) (local.get $kl) (global.get $sb_base) (global.get $sb_len))))

  (func $set_str_state (param $kp i32) (param $kl i32) (param $p i32) (param $n i32)
    (call $sb_reset)
    (call $sb_json_string (local.get $p) (local.get $n))
    (drop (call $host_state_write (local.get $kp) (local.get $kl) (global.get $sb_base) (global.get $sb_len))))

  (func $buffer_mode (result i32)
    (local $p i32)
    (local.set $p (call $state_str (global.get $key_ui_buffer_mode) (call $strlen (global.get $key_ui_buffer_mode))
      (global.get $val_view) (call $strlen (global.get $val_view))))
    (select (global.get $val_edit) (global.get $val_view)
      (call $str_cstr_eq (local.get $p) (global.get $str_len) (global.get $val_edit))))

  (func $mode (result i32)
    (local $p i32) (local $n i32)
    (local.set $p (call $state_str (global.get $key_ui_mode) (call $strlen (global.get $key_ui_mode)) (global.get $val_view) (call $strlen (global.get $val_view))))
    (local.set $n (global.get $str_len))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $val_edit)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $val_agent))
      (then
        (if (i32.and (global.get $mobile) (call $agent_open)) (then (return (i32.const 2))))
        (return (i32.eq (call $buffer_mode) (global.get $val_edit)))))
    (i32.const 0))

  (func $agent_open (result i32)
    (call $state_bool (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.const 1)))

  (func $agent_working (result i32)
    (local $p i32) (local $n i32)
    (local.set $p (call $state_str (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_idle) (call $strlen (global.get $val_idle))))
    (local.set $n (global.get $str_len))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $val_idle)) (then (return (i32.const 0))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $val_error)) (then (return (i32.const 0))))
    (i32.const 1))

  (func $line_key (param $index i32) (result i32)
    (local $n i32)
    (local.set $n (call $copy_cstr (i32.const 112000) (global.get $key_agent_line)))
    (local.set $n (i32.add (local.get $n) (call $write_u32 (i32.add (i32.const 112000) (local.get $n)) (local.get $index))))
    (i32.store8 (i32.add (i32.const 112000) (local.get $n)) (i32.const 0))
    (global.set $line_key_len (local.get $n))
    (i32.const 112000))

  (func $temp_id (param $prefix i32) (param $index i32) (result i32)
    (local $n i32)
    (local.set $n (call $copy_cstr (i32.const 112000) (local.get $prefix)))
    (i32.store8 (i32.add (i32.const 112000) (local.get $n)) (i32.const 45))
    (local.set $n (i32.add (local.get $n) (i32.const 1)))
    (local.set $n (i32.add (local.get $n) (call $write_u32 (i32.add (i32.const 112000) (local.get $n)) (local.get $index))))
    (i32.store8 (i32.add (i32.const 112000) (local.get $n)) (i32.const 0))
    (global.set $line_key_len (local.get $n))
    (i32.const 112000))

  (func $add_line (param $prefix i32) (param $prefixlen i32) (param $text i32) (param $textlen i32)
    (local $count i32) (local $key i32)
    (local.set $count (call $state_num (global.get $key_agent_count) (call $strlen (global.get $key_agent_count)) (i32.const 0)))
    (local.set $count (i32.add (local.get $count) (i32.const 1)))
    (call $set_num_state (global.get $key_agent_count) (call $strlen (global.get $key_agent_count)) (local.get $count))
    (local.set $key (call $line_key (local.get $count)))
    (call $sb_reset)
    (call $sb_byte (i32.const 34))
    (if (i32.gt_u (local.get $prefixlen) (i32.const 0))
      (then (call $sb_escape_json (local.get $prefix) (local.get $prefixlen))))
    (call $sb_escape_json (local.get $text) (local.get $textlen))
    (call $sb_byte (i32.const 34))
    (drop (call $host_state_write (local.get $key) (global.get $line_key_len) (global.get $sb_base) (global.get $sb_len))))

  ;; ---------------------------------------------------------------------------
  ;; Generic semantic view nodes
  ;; ---------------------------------------------------------------------------
  (func $child_sep
    (local $addr i32) (local $count i32)
    (if (i32.eqz (global.get $node_depth)) (then (return)))
    (local.set $addr (i32.add (i32.const 118000) (i32.mul (i32.sub (global.get $node_depth) (i32.const 1)) (i32.const 4))))
    (local.set $count (i32.load (local.get $addr)))
    (if (i32.gt_u (local.get $count) (i32.const 0)) (then (call $out_byte (i32.const 44))))
    (i32.store (local.get $addr) (i32.add (local.get $count) (i32.const 1))))

  (func $children_begin
    (i32.store (i32.add (i32.const 118000) (i32.mul (global.get $node_depth) (i32.const 4))) (i32.const 0))
    (global.set $node_depth (i32.add (global.get $node_depth) (i32.const 1))))

  (func $children_end
    (global.set $node_depth (i32.sub (global.get $node_depth) (i32.const 1)))
    (call $out_byte (i32.const 93)))

  (func $node_open (param $id i32) (param $tag i32) (param $cls i32)
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (local.get $tag) (call $strlen (local.get $tag)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (local.get $cls) (call $strlen (local.get $cls)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_children))
    (call $out_byte (i32.const 91))
    (call $children_begin))

  (func $node_open_auto (param $id i32) (param $tag i32) (param $cls i32)
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (local.get $tag) (call $strlen (local.get $tag)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (local.get $cls) (call $strlen (local.get $cls)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_props))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $prop_autoscroll))
    (call $out_str (global.get $val_true) (call $strlen (global.get $val_true)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_children))
    (call $out_byte (i32.const 91))
    (call $children_begin))

  (func $node_open_dyn (param $id i32) (param $tag i32)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (local.get $tag) (call $strlen (local.get $tag)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_byte (i32.const 34)))

  (func $node_open_dyn_end
    (call $out_byte (i32.const 34))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_children))
    (call $out_byte (i32.const 91))
    (call $children_begin))

  (func $node_close
    (call $children_end)
    (call $out_byte (i32.const 125)))

  (func $node_text (param $id i32) (param $tag i32) (param $cls i32) (param $text i32) (param $n i32)
    (call $node_open (local.get $id) (local.get $tag) (local.get $cls))
    (call $children_end)
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $field_text))
    (call $out_json (local.get $text) (local.get $n))
    (call $out_byte (i32.const 125)))

  (func $button (param $id i32) (param $label i32) (param $cls i32) (param $action i32)
    (call $button_disabled (local.get $id) (local.get $label) (local.get $cls) (local.get $action) (i32.const 0)))

  (func $maybe_immediate (param $action i32)
    (if (i32.eq (local.get $action) (global.get $op_project_import))
      (then
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $key_immediate))
        (call $out_json (local.get $action) (call $strlen (local.get $action)))
        (return)))
    (if (call $str_cstr_eq (local.get $action) (call $strlen (local.get $action)) (global.get $id_import))
      (then
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $key_immediate))
        (call $out_json (global.get $op_import_workspace) (call $strlen (global.get $op_import_workspace))))
      (else
        (if (call $str_cstr_eq (local.get $action) (call $strlen (local.get $action)) (global.get $op_recover))
          (then
            (call $out_byte (i32.const 44))
            (call $out_key (global.get $key_immediate))
            (call $out_json (global.get $op_recover) (call $strlen (global.get $op_recover))))
          (else
            (if (call $str_cstr_eq (local.get $action) (call $strlen (local.get $action)) (i32.const 21504))
              (then
                (call $out_byte (i32.const 44))
                (call $out_key (global.get $key_immediate))
                (call $out_json (global.get $imm_stop) (call $strlen (global.get $imm_stop))))))))))

  (func $button_disabled_n (param $id i32) (param $label i32) (param $labelLen i32) (param $cls i32) (param $action i32) (param $disabled i32)
    (local $pressed i32)
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (global.get $tag_button) (call $strlen (global.get $tag_button)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (local.get $cls) (call $strlen (local.get $cls)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_type))
    (call $out_json (global.get $tag_button) (call $strlen (global.get $tag_button)))
    (if (i32.or (i32.eq (local.get $cls) (global.get $cls_btn_seg_on))
          (i32.or (i32.eq (local.get $cls) (global.get $cls_btn_seg)) (i32.eq (local.get $cls) (global.get $cls_btn_agent))))
      (then
        (local.set $pressed (select (global.get $val_true) (global.get $val_false) (i32.eq (local.get $cls) (global.get $cls_btn_seg_on))))
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $attr_aria_pressed))
        (call $out_json (local.get $pressed) (call $strlen (local.get $pressed)))))
    (if (i32.eq (local.get $action) (global.get $id_commands))
      (then
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $attr_aria_haspopup))
        (call $out_json (global.get $tag_dialog) (call $strlen (global.get $tag_dialog)))))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $field_text))
    (call $out_json (local.get $label) (local.get $labelLen))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_events))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $ev_click))
    (call $out_json (local.get $action) (call $strlen (local.get $action)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_props))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $attr_disabled))
    (if (local.get $disabled)
      (then (call $out_str (global.get $val_true) (call $strlen (global.get $val_true))))
      (else (call $out_str (global.get $val_false) (call $strlen (global.get $val_false)))))
    (call $maybe_immediate (local.get $action))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 125)))

  (func $button_disabled (param $id i32) (param $label i32) (param $cls i32) (param $action i32) (param $disabled i32)
    (call $button_disabled_n (local.get $id) (local.get $label) (call $strlen (local.get $label)) (local.get $cls) (local.get $action) (local.get $disabled)))

  (func $button_n (param $id i32) (param $label i32) (param $labelLen i32) (param $cls i32) (param $action i32)
    (call $button_disabled_n (local.get $id) (local.get $label) (local.get $labelLen) (local.get $cls) (local.get $action) (i32.const 0)))

  (func $click_div (param $id i32) (param $cls i32) (param $action i32)
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (global.get $tag_div) (call $strlen (global.get $tag_div)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (local.get $cls) (call $strlen (local.get $cls)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_events))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $ev_click))
    (call $out_json (local.get $action) (call $strlen (local.get $action)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 125)))

  (func $input_text (param $id i32) (param $cls i32) (param $placeholder i32) (param $value i32) (param $valueLen i32) (param $action i32)
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (global.get $tag_input) (call $strlen (global.get $tag_input)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (local.get $cls) (call $strlen (local.get $cls)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_type))
    (call $out_json (global.get $field_text) (call $strlen (global.get $field_text)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_placeholder))
    (call $out_json (local.get $placeholder) (call $strlen (local.get $placeholder)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_aria_label))
    (call $out_json (local.get $placeholder) (call $strlen (local.get $placeholder)))
    (if (i32.eq (local.get $id) (global.get $id_command_query))
      (then
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $attr_maxlength))
        (call $out_i32 (i32.const 96))))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_props))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $field_value))
    (call $out_json (local.get $value) (local.get $valueLen))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_events))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $ev_input))
    (call $out_json (local.get $action) (call $strlen (local.get $action)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 125)))

  (func $password_input (param $id i32) (param $placeholder i32)
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (global.get $tag_input) (call $strlen (global.get $tag_input)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (global.get $cls_secret_input) (call $strlen (global.get $cls_secret_input)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_type))
    (call $out_json (global.get $val_password) (call $strlen (global.get $val_password)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_placeholder))
    (call $out_json (local.get $placeholder) (call $strlen (local.get $placeholder)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_aria_label))
    (call $out_json (local.get $placeholder) (call $strlen (local.get $placeholder)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 125)))

  (func $textarea_buffer (param $id i32) (param $cls i32) (param $label i32) (param $placeholder i32) (param $buf i32) (param $counter i32) (param $action i32) (param $withRange i32)
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (local.get $id) (call $strlen (local.get $id)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (global.get $tag_textarea) (call $strlen (global.get $tag_textarea)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (local.get $cls) (call $strlen (local.get $cls)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_aria_label))
    (call $out_json (local.get $label) (call $strlen (local.get $label)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_placeholder))
    (call $out_json (local.get $placeholder) (call $strlen (local.get $placeholder)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_props))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $prop_value_buffer))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $prop_name))
    (call $out_json (local.get $buf) (call $strlen (local.get $buf)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $prop_counter))
    (call $out_i32 (local.get $counter))
    (if (local.get $withRange)
      (then
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $prop_source_range))
        (call $out_byte (i32.const 123))
        (call $out_key (global.get $field_start))
        (call $out_i32 (global.get $sel_start))
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $field_end))
        (call $out_i32 (global.get $sel_end))
        (call $out_byte (i32.const 125))))
    (call $out_byte (i32.const 125))
    (if (global.get $read_only)
      (then
        (call $out_byte (i32.const 44))
        (call $out_key (global.get $prop_readonly))
        (call $out_str (global.get $val_true) (call $strlen (global.get $val_true)))))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_events))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $ev_input))
    (call $out_json (local.get $action) (call $strlen (local.get $action)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 125)))

  ;; ---------------------------------------------------------------------------
  ;; Dynamic lists rendered from WAT-owned lines and host metadata
  ;; ---------------------------------------------------------------------------
  (func $render_transcript
    (local $count i32) (local $i i32) (local $start i32)
    (local $key i32) (local $p i32) (local $n i32) (local $id i32) (local $cls i32)
    (local.set $count (call $state_num (global.get $key_agent_count) (call $strlen (global.get $key_agent_count)) (i32.const 0)))
    (local.set $start (i32.const 1))
    (if (i32.eqz (local.get $count))
      (then
        (if (call $has_connections)
          (then (call $node_text (global.get $id_lines) (global.get $tag_div) (global.get $cls_empty) (global.get $msg_no_messages) (call $strlen (global.get $msg_no_messages)))))
        (return)))
    (local.set $i (local.get $start))
    (block $done
      (loop $loop
        (br_if $done (i32.gt_u (local.get $i) (local.get $count)))
        (local.set $key (call $line_key (local.get $i)))
        (local.set $p (call $state_str (local.get $key) (global.get $line_key_len) (i32.const 0) (i32.const 0)))
        (local.set $n (global.get $str_len))
        (if (i32.and (local.get $p) (i32.ge_u (local.get $n) (i32.const 2)))
          (then
            (local.set $id (call $temp_id (global.get $id_lines) (local.get $i)))
            (local.set $cls (global.get $cls_activity_row))
            (if (call $starts_with (local.get $p) (local.get $n) (global.get $prefix_you))
              (then (local.set $cls (global.get $cls_message_you))))
            (if (call $starts_with (local.get $p) (local.get $n) (global.get $prefix_agent))
              (then (local.set $cls (global.get $cls_message_agent))))
            (call $node_text (local.get $id) (global.get $tag_div) (local.get $cls) (local.get $p) (local.get $n))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop))))

  (func $render_activity_logs
    (local $p i32) (local $n i32) (local $i i32) (local $end i32) (local $line i32) (local $id i32)
    (local.set $p (call $state_str (global.get $key_host_activity) (call $strlen (global.get $key_host_activity)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (if (i32.eqz (local.get $n))
      (then
        (call $node_text (global.get $id_activity_empty) (global.get $tag_div) (global.get $cls_empty) (global.get $msg_no_activity) (call $strlen (global.get $msg_no_activity))))
      (else
        (block $done
          (loop $loop
            (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
            (local.set $end (call $line_end (local.get $p) (local.get $n) (local.get $i)))
            (if (i32.gt_u (local.get $end) (local.get $i))
              (then
                (local.set $id (call $temp_id (global.get $id_activity_line_prefix) (local.get $line)))
                (call $node_text (local.get $id) (global.get $tag_div) (global.get $cls_line) (i32.add (local.get $p) (local.get $i)) (i32.sub (local.get $end) (local.get $i)))))
            (local.set $line (i32.add (local.get $line) (i32.const 1)))
            (local.set $i (i32.add (local.get $end) (i32.const 1)))
            (br $loop))))))

  (func $render_activity
    (local $p i32) (local $n i32)
    (local.set $p (call $state_str (global.get $key_agent_activity) (call $strlen (global.get $key_agent_activity)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (if (i32.and (local.get $p) (i32.gt_u (local.get $n) (i32.const 0)))
      (then
        (call $node_text (global.get $id_agent_activity) (global.get $tag_div) (global.get $cls_activity_row) (local.get $p) (local.get $n)))))

  (func $temp_action (param $prefix i32) (param $value i32) (result i32)
    (local $n i32)
    (local.set $n (call $copy_cstr (i32.const 114000) (local.get $prefix)))
    (local.set $n (i32.add (local.get $n) (call $write_u32 (i32.add (i32.const 114000) (local.get $n)) (local.get $value))))
    (i32.store8 (i32.add (i32.const 114000) (local.get $n)) (i32.const 0))
    (i32.const 114000))

  (func $line_at (param $p i32) (param $n i32) (param $index i32) (result i32)
    (local $i i32) (local $line i32)
    (block $done
      (loop $outer
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (if (i32.eq (local.get $line) (local.get $index)) (then (return (local.get $i))))
        (block $skip
          (loop $next
            (br_if $skip (i32.ge_u (local.get $i) (local.get $n)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 10))
              (then (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $skip)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $next)))
        (local.set $line (i32.add (local.get $line) (i32.const 1)))
        (br $outer)))
    (i32.const -1))

  (func $line_end (param $p i32) (param $n i32) (param $start i32) (result i32)
    (local $i i32)
    (local.set $i (local.get $start))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 10))
          (then (br $done)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (local.get $i))

  (func $bar_at (param $p i32) (param $start i32) (param $end i32) (result i32)
    (local $i i32)
    (local.set $i (local.get $start))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $end)))
        (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 124))
          (then (br $done)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)))
    (local.get $i))

  (func $render_diag
    (local $p i32) (local $n i32) (local $i i32) (local $end i32) (local $bar i32)
    (local $line i32) (local $id i32) (local $action i32) (local $off i32)
    (local.set $p (call $state_str (global.get $key_host_diagnostics) (call $strlen (global.get $key_host_diagnostics)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (if (i32.eqz (local.get $p))
      (then
        (call $node_text (global.get $id_diag) (global.get $tag_div) (global.get $cls_empty) (global.get $msg_no_activity) (call $strlen (global.get $msg_no_activity)))
        (return)))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $end (call $line_end (local.get $p) (local.get $n) (local.get $i)))
        (local.set $bar (call $bar_at (local.get $p) (local.get $i) (local.get $end)))
        (block $skip
          (br_if $skip (i32.ge_u (local.get $bar) (local.get $end)))
          (local.set $off (call $json_num_at (i32.add (local.get $p) (local.get $i)) (i32.sub (local.get $bar) (local.get $i)) (i32.const 0)))
          (local.set $action (call $temp_action (global.get $act_diag_prefix) (local.get $off)))
          (local.set $id (call $temp_id (global.get $id_diag) (local.get $line)))
          (call $button_n (local.get $id) (i32.add (local.get $p) (i32.add (local.get $bar) (i32.const 1))) (i32.sub (local.get $end) (i32.add (local.get $bar) (i32.const 1))) (global.get $cls_diag_row) (local.get $action))
          (local.set $line (i32.add (local.get $line) (i32.const 1))))
        (local.set $i (i32.add (local.get $end) (i32.const 1)))
        (br $loop)))
    (if (i32.eqz (local.get $line))
      (then (call $node_text (global.get $id_diag) (global.get $tag_div) (global.get $cls_empty) (global.get $msg_no_activity) (call $strlen (global.get $msg_no_activity))))))

  (func $render_history
    (local $p i32) (local $n i32) (local $i i32) (local $end i32) (local $bar i32)
    (local $line i32) (local $id i32) (local $action i32) (local $rev i32)
    (local.set $p (call $state_str (global.get $key_host_history) (call $strlen (global.get $key_host_history)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (if (i32.eqz (local.get $p))
      (then
        (call $node_text (global.get $id_history) (global.get $tag_div) (global.get $cls_empty) (global.get $lbl_history) (call $strlen (global.get $lbl_history)))
        (return)))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $end (call $line_end (local.get $p) (local.get $n) (local.get $i)))
        (local.set $bar (call $bar_at (local.get $p) (local.get $i) (local.get $end)))
        (block $skip
          (br_if $skip (i32.ge_u (local.get $bar) (local.get $end)))
          (local.set $rev (call $json_num_at (i32.add (local.get $p) (local.get $i)) (i32.sub (local.get $bar) (local.get $i)) (i32.const 0)))
          (local.set $id (call $temp_id (global.get $id_history) (local.get $line)))
          (call $node_open (local.get $id) (global.get $tag_div) (global.get $cls_history_row))
          (local.set $id (call $temp_id (global.get $lbl_restore) (local.get $line)))
          (call $node_text (local.get $id) (global.get $tag_span) (global.get $cls_line) (i32.add (local.get $p) (i32.add (local.get $bar) (i32.const 1))) (i32.sub (local.get $end) (i32.add (local.get $bar) (i32.const 1))))
          (local.set $action (call $temp_action (global.get $act_diff_prefix) (local.get $rev)))
          (local.set $id (call $temp_id (global.get $act_diff_prefix) (local.get $line)))
          (call $button (local.get $id) (global.get $lbl_diff) (global.get $cls_btn) (local.get $action))
          (local.set $action (call $temp_action (global.get $act_restore_prefix) (local.get $rev)))
          (local.set $id (call $temp_id (global.get $act_restore_prefix) (local.get $line)))
          (call $button_disabled (local.get $id) (global.get $lbl_restore) (global.get $cls_btn) (local.get $action) (global.get $read_only))
          (call $node_close)
          (local.set $line (i32.add (local.get $line) (i32.const 1))))
        (local.set $i (i32.add (local.get $end) (i32.const 1)))
        (br $loop))))

  (func $render_diff
    (local $p i32) (local $n i32) (local $id i32)
    (local.set $p (call $state_str (global.get $key_host_diff) (call $strlen (global.get $key_host_diff)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (if (i32.and (local.get $p) (i32.gt_u (local.get $n) (i32.const 0)))
      (then
        (local.set $id (call $temp_id (global.get $lbl_diff) (i32.const 0)))
        (call $node_text (local.get $id) (global.get $tag_pre) (global.get $cls_line) (local.get $p) (local.get $n)))))

  (func $provider_button (param $index i32) (param $label i32)
    (local $id i32) (local $action i32)
    (local.set $id (call $temp_id (global.get $id_provider_prefix) (local.get $index)))
    (local.set $action (call $temp_action (global.get $act_provider_prefix) (local.get $index)))
    (if (i32.eq (global.get $sel_provider) (local.get $index))
      (then (call $button (local.get $id) (local.get $label) (global.get $cls_btn_primary) (local.get $action)))
      (else (call $button (local.get $id) (local.get $label) (global.get $cls_btn) (local.get $action)))))

  (func $render_provider_form
    (local $p i32) (local $n i32)
    (call $node_text (global.get $id_provider_label) (global.get $tag_span) (global.get $cls_muted) (global.get $lbl_provider) (call $strlen (global.get $lbl_provider)))
    (call $node_open (global.get $id_provider_row) (global.get $tag_div) (global.get $cls_row))
    (call $provider_button (i32.const 0) (global.get $lbl_p_openai))
    (call $provider_button (i32.const 1) (global.get $lbl_p_openrouter))
    (call $provider_button (i32.const 2) (global.get $lbl_p_groq))
    (call $provider_button (i32.const 3) (global.get $lbl_p_deepseek))
    (call $provider_button (i32.const 4) (global.get $lbl_p_xai))
    (call $provider_button (i32.const 5) (global.get $lbl_p_mistral))
    (call $provider_button (i32.const 6) (global.get $lbl_p_ollama))
    (call $provider_button (i32.const 7) (global.get $lbl_p_opencode))
    (call $provider_button (i32.const 8) (global.get $lbl_p_opencode_go))
    (call $provider_button (i32.const 9) (global.get $lbl_p_ollama_cloud))
    (call $node_close)
    (call $node_text (global.get $id_api_key_label) (global.get $tag_span) (global.get $cls_muted) (global.get $lbl_api_key) (call $strlen (global.get $lbl_api_key)))
    (call $password_input (global.get $id_api_key) (global.get $lbl_api_key_placeholder))
    (call $node_open (global.get $id_connect_row) (global.get $tag_div) (global.get $cls_row))
    (call $button (global.get $id_connect_provider) (global.get $lbl_connect_provider) (global.get $cls_btn_primary) (global.get $id_connect_provider))
    (call $node_close)
    (local.set $p (call $state_str (global.get $key_connect_status) (call $strlen (global.get $key_connect_status)) (global.get $empty) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (call $node_text (global.get $id_connect_status) (global.get $tag_span) (global.get $cls_muted) (local.get $p) (local.get $n)))

  (func $render_models
    (local $p i32) (local $n i32) (local $i i32) (local $end i32) (local $b1 i32) (local $b2 i32) (local $b3 i32)
    (local $line i32) (local $id i32) (local $action i32) (local $selp i32) (local $seln i32)
    (local $selmp i32) (local $selmn i32)
    (local $idp i32) (local $idn i32) (local $labelp i32) (local $labeln i32)
    (local $modelp i32) (local $modeln i32) (local $out i32) (local $outn i32) (local $cls i32)
    (local.set $p (call $state_str (global.get $key_host_models) (call $strlen (global.get $key_host_models)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (if (i32.eqz (local.get $n)) (then (return)))
    (local.set $selmp (call $state_str (global.get $key_agent_model) (call $strlen (global.get $key_agent_model)) (global.get $empty) (i32.const 0)))
    (local.set $selmn (global.get $str_len))
    (local.set $selp (call $state_str (global.get $key_agent_connection) (call $strlen (global.get $key_agent_connection)) (global.get $empty) (i32.const 0)))
    (local.set $seln (global.get $str_len))
    (call $node_text (global.get $id_models_label) (global.get $tag_span) (global.get $cls_muted) (global.get $lbl_models) (call $strlen (global.get $lbl_models)))
    (call $node_open (global.get $id_models_row) (global.get $tag_div) (global.get $cls_row))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $end (call $line_end (local.get $p) (local.get $n) (local.get $i)))
        (local.set $b1 (call $bar_at (local.get $p) (local.get $i) (local.get $end)))
        (block $skip
          (br_if $skip (i32.ge_u (local.get $b1) (local.get $end)))
          (local.set $b2 (call $bar_at (local.get $p) (i32.add (local.get $b1) (i32.const 1)) (local.get $end)))
          (br_if $skip (i32.ge_u (local.get $b2) (local.get $end)))
          (local.set $b3 (call $bar_at (local.get $p) (i32.add (local.get $b2) (i32.const 1)) (local.get $end)))
          (br_if $skip (i32.ge_u (local.get $b3) (local.get $end)))
          (local.set $idp (i32.add (local.get $p) (i32.add (local.get $b1) (i32.const 1))))
          (local.set $idn (i32.sub (local.get $b2) (i32.add (local.get $b1) (i32.const 1))))
          (local.set $labelp (i32.add (local.get $p) (i32.add (local.get $b2) (i32.const 1))))
          (local.set $labeln (i32.sub (local.get $b3) (i32.add (local.get $b2) (i32.const 1))))
          (local.set $modelp (i32.add (local.get $p) (i32.add (local.get $b3) (i32.const 1))))
          (local.set $modeln (i32.sub (local.get $end) (i32.add (local.get $b3) (i32.const 1))))
          (local.set $outn (call $copy_range (i32.const 107000) (local.get $labelp) (local.get $labeln)))
          (local.set $outn (i32.add (local.get $outn) (call $copy_range (i32.add (i32.const 107000) (local.get $outn)) (global.get $lbl_model_sep) (call $strlen (global.get $lbl_model_sep)))))
          (local.set $outn (i32.add (local.get $outn) (call $copy_range (i32.add (i32.const 107000) (local.get $outn)) (local.get $modelp) (local.get $modeln))))
          (local.set $id (call $temp_id (global.get $id_model_prefix) (local.get $line)))
          (local.set $action (call $temp_action (global.get $act_model_prefix) (local.get $line)))
          (local.set $cls (global.get $cls_btn))
          (if (i32.and
                (i32.and (i32.gt_u (local.get $selmn) (i32.const 0)) (i32.gt_u (local.get $seln) (i32.const 0)))
                (i32.and
                  (call $streq (local.get $modelp) (local.get $modeln) (local.get $selmp) (local.get $selmn))
                  (call $streq (local.get $idp) (local.get $idn) (local.get $selp) (local.get $seln))))
            (then (local.set $cls (global.get $cls_btn_primary))))
          (call $button_n (local.get $id) (i32.const 107000) (local.get $outn) (local.get $cls) (local.get $action))
          (local.set $line (i32.add (local.get $line) (i32.const 1))))
        (local.set $i (i32.add (local.get $end) (i32.const 1)))
        (br $loop)))
    (call $node_close))

  (func $render_connections
    (local $p i32) (local $n i32) (local $i i32) (local $end i32) (local $bar i32)
    (local $line i32) (local $id i32) (local $action i32) (local $conn i32)
    (local $b2 i32) (local $idp i32) (local $idn i32) (local $labelp i32) (local $labeln i32)
    (local $selp i32) (local $seln i32) (local $cls i32)
    (local.set $p (call $state_str (global.get $key_host_connections) (call $strlen (global.get $key_host_connections)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (local.set $selp (call $state_str (global.get $key_agent_connection) (call $strlen (global.get $key_agent_connection)) (global.get $empty) (i32.const 0)))
    (local.set $seln (global.get $str_len))
    (if (i32.eqz (local.get $p))
      (then
        (call $node_text (global.get $id_connections) (global.get $tag_div) (global.get $cls_empty) (global.get $msg_no_connection) (call $strlen (global.get $msg_no_connection)))))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $end (call $line_end (local.get $p) (local.get $n) (local.get $i)))
        (local.set $bar (call $bar_at (local.get $p) (local.get $i) (local.get $end)))
        (block $skip
          (br_if $skip (i32.ge_u (local.get $bar) (local.get $end)))
          (local.set $b2 (call $bar_at (local.get $p) (i32.add (local.get $bar) (i32.const 1)) (local.get $end)))
          (br_if $skip (i32.ge_u (local.get $b2) (local.get $end)))
          (local.set $conn (call $json_num_at (i32.add (local.get $p) (local.get $i)) (i32.sub (local.get $bar) (local.get $i)) (i32.const 0)))
          (local.set $idp (i32.add (local.get $p) (i32.add (local.get $bar) (i32.const 1))))
          (local.set $idn (i32.sub (local.get $b2) (i32.add (local.get $bar) (i32.const 1))))
          (local.set $labelp (i32.add (local.get $p) (i32.add (local.get $b2) (i32.const 1))))
          (local.set $labeln (i32.sub (local.get $end) (i32.add (local.get $b2) (i32.const 1))))
          (local.set $cls (global.get $cls_conn_row))
          (if (i32.and (i32.gt_u (local.get $seln) (i32.const 0)) (call $streq (local.get $idp) (local.get $idn) (local.get $selp) (local.get $seln)))
            (then (local.set $cls (global.get $cls_btn_primary))))
          (local.set $action (call $temp_action (global.get $act_connect_prefix) (local.get $conn)))
          (local.set $id (call $temp_id (global.get $id_connections) (local.get $line)))
          (call $button_n (local.get $id) (local.get $labelp) (local.get $labeln) (local.get $cls) (local.get $action))
          (local.set $line (i32.add (local.get $line) (i32.const 1))))
        (local.set $i (i32.add (local.get $end) (i32.const 1)))
        (br $loop)))
    (call $render_provider_form)
    (call $render_models))

  ;; ---------------------------------------------------------------------------
  ;; Product surfaces. Every label, class and layout decision lives here.
  ;; ---------------------------------------------------------------------------
  (func $render_header
    (local $mode i32) (local $p i32) (local $label i32)
    (local.set $mode (call $mode))
    (call $node_open (global.get $id_toolbar) (global.get $tag_header) (global.get $cls_bar))
    (call $node_text (global.get $id_wordmark) (global.get $tag_span) (global.get $id_wordmark) (global.get $lbl_wordmark) (global.get $len_ui_title))
    (local.set $p (call $state_str (global.get $id_host_workspace) (call $strlen (global.get $id_host_workspace)) (global.get $lbl_untitled) (call $strlen (global.get $lbl_untitled))))
    (local.set $label (call $app_alloc (i32.add (global.get $str_len) (i32.const 1))))
    (if (local.get $label) (then (drop (call $copy_range (local.get $label) (local.get $p) (global.get $str_len)))))
    (call $button (global.get $lbl_workspace) (local.get $label) (global.get $cls_btn_brand) (global.get $action_ws))
    (call $node_open (global.get $cls_bar_spacer) (global.get $tag_span) (global.get $cls_bar_spacer))
    (call $node_close)
    (if (i32.eqz (local.get $mode))
      (then (call $button (global.get $lbl_view) (global.get $lbl_view) (global.get $cls_btn_seg_on) (global.get $action_view)))
      (else (call $button (global.get $lbl_view) (global.get $lbl_view) (global.get $cls_btn_seg) (global.get $action_view))))
    (if (i32.eq (local.get $mode) (i32.const 1))
      (then (call $button (global.get $lbl_edit) (global.get $lbl_edit) (global.get $cls_btn_seg_on) (global.get $action_edit)))
      (else (call $button (global.get $lbl_edit) (global.get $lbl_edit) (global.get $cls_btn_seg) (global.get $action_edit))))
    (if (global.get $read_only)
      (then (call $button_disabled (global.get $lbl_run) (global.get $lbl_run) (global.get $cls_btn_primary) (global.get $action_run) (i32.const 1)))
      (else (call $button (global.get $lbl_run) (global.get $lbl_run) (global.get $cls_btn_primary) (global.get $action_run))))
    (if (i32.and (call $agent_open) (i32.or (i32.eqz (global.get $mobile)) (i32.eq (local.get $mode) (i32.const 2))))
      (then (call $button (global.get $action_agent) (global.get $lbl_agent) (global.get $cls_btn_seg_on) (global.get $action_agent)))
      (else (call $button (global.get $action_agent) (global.get $lbl_agent) (global.get $cls_btn_agent) (global.get $action_agent))))
    (call $button (global.get $lbl_more) (global.get $lbl_more) (global.get $cls_btn) (global.get $action_more))
    (call $node_close))

  (func $render_app
    (local $count i32)
    (call $node_open (global.get $id_app) (global.get $tag_section) (global.get $cls_pane_app))
    (call $node_text (global.get $id_app_title) (global.get $tag_h1) (global.get $cls_app_title) (global.get $lbl_preview) (call $strlen (global.get $lbl_preview)))
    (call $node_open (global.get $id_preview_content) (global.get $tag_div) (global.get $id_preview_content))
    (call $node_text (global.get $id_counter_title) (global.get $tag_h2) (global.get $empty) (global.get $lbl_counter_title) (call $strlen (global.get $lbl_counter_title)))
    (local.set $count (call $state_num (global.get $key_counter) (call $strlen (global.get $key_counter)) (i32.const 0)))
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (global.get $id_count) (call $strlen (global.get $id_count)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (global.get $tag_div) (call $strlen (global.get $tag_div)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (global.get $cls_counter) (call $strlen (global.get $cls_counter)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $field_text))
    (call $out_byte (i32.const 34))
    (call $out_i32 (local.get $count))
    (call $out_byte (i32.const 34))
    (call $out_byte (i32.const 125))
    (call $node_open (global.get $id_counter_row) (global.get $tag_div) (global.get $cls_row))
    (if (global.get $read_only)
      (then
        (call $button_disabled (global.get $id_inc) (global.get $lbl_increment) (global.get $cls_btn) (global.get $id_inc) (i32.const 1))
        (call $button_disabled (global.get $id_reset) (global.get $lbl_reset) (global.get $cls_btn) (global.get $id_reset) (i32.const 1)))
      (else
        (call $button (global.get $id_inc) (global.get $lbl_increment) (global.get $cls_btn) (global.get $id_inc))
        (call $button (global.get $id_reset) (global.get $lbl_reset) (global.get $cls_btn) (global.get $id_reset))))
    (call $node_close)
    (call $node_text (global.get $id_app_note) (global.get $tag_p) (global.get $cls_muted) (global.get $msg_self) (call $strlen (global.get $msg_self)))
    (call $node_close)
    (call $node_close))

  (func $render_project_files
    (local $p i32) (local $n i32) (local $start i32) (local $end i32)
    (local $bar i32) (local $id i32) (local $selected i32) (local $selected_len i32) (local $cls i32)
    (local.set $selected (call $state_str (global.get $key_project_selected) (call $strlen (global.get $key_project_selected)) (global.get $entry_path) (call $strlen (global.get $entry_path))))
    (local.set $selected_len (global.get $str_len))
    (local.set $p (call $state_str (global.get $key_project_files) (call $strlen (global.get $key_project_files)) (global.get $empty) (call $strlen (global.get $empty))))
    (local.set $n (global.get $str_len))
    (call $node_open (global.get $id_project_paths) (global.get $tag_div) (global.get $cls_project_files))
    (block $done
      (loop $rows
        (br_if $done (i32.ge_u (local.get $start) (local.get $n)))
        (local.set $end (local.get $start))
        (block $newline
          (loop $scan
            (br_if $newline (i32.ge_u (local.get $end) (local.get $n)))
            (br_if $newline (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $end))) (i32.const 10)))
            (local.set $end (i32.add (local.get $end) (i32.const 1)))
            (br $scan)))
        (local.set $bar (local.get $start))
        (block $delimiter
          (loop $scan
            (br_if $delimiter (i32.ge_u (local.get $bar) (local.get $end)))
            (br_if $delimiter (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $bar))) (i32.const 124)))
            (local.set $bar (i32.add (local.get $bar) (i32.const 1)))
            (br $scan)))
        (if (i32.lt_u (local.get $bar) (local.get $end))
          (then
            (local.set $id (call $temp_id (global.get $id_project_file)
              (call $json_num_at (i32.add (local.get $p) (local.get $start)) (i32.sub (local.get $bar) (local.get $start)) (i32.const 0))))
            (local.set $bar (i32.add (local.get $bar) (i32.const 1)))
            (local.set $cls (global.get $cls_btn))
            (if (call $streq (i32.add (local.get $p) (local.get $bar)) (i32.sub (local.get $end) (local.get $bar)) (local.get $selected) (local.get $selected_len))
              (then (local.set $cls (global.get $cls_file_active))))
            (call $button_n (local.get $id) (i32.add (local.get $p) (local.get $bar))
              (i32.sub (local.get $end) (local.get $bar)) (local.get $cls) (local.get $id))))
        (local.set $start (i32.add (local.get $end) (i32.const 1)))
        (br $rows)))
    (call $node_close))

  (func $host_flag (param $key i32) (result i32)
    (call $state_bool (local.get $key) (call $strlen (local.get $key)) (i32.const 0)))

  (func $render_project_panel (param $entry i32)
    (local $p i32) (local $branch i32) (local $branch_len i32)
    (call $node_open (global.get $id_project_panel) (global.get $tag_div) (global.get $cls_project_panel))
    (call $render_project_files)
    (call $node_open (global.get $id_project_entry) (global.get $tag_div) (global.get $cls_row))
    (if (call $state_bool (global.get $key_project_prev) (call $strlen (global.get $key_project_prev)) (i32.const 0)) (then (call $button_disabled (global.get $op_project_prev) (global.get $lbl_project_prev) (global.get $cls_btn) (global.get $op_project_prev) (i32.const 0))))
    (if (call $state_bool (global.get $key_project_next) (call $strlen (global.get $key_project_next)) (i32.const 0)) (then (call $button_disabled (global.get $op_project_next) (global.get $lbl_project_next) (global.get $cls_btn) (global.get $op_project_next) (i32.const 0))))
    (local.set $p (call $state_str (global.get $key_project_path) (call $strlen (global.get $key_project_path)) (global.get $empty) (call $strlen (global.get $empty))))
    (call $input_text (global.get $id_project_path) (global.get $cls_find_input) (global.get $lbl_project_path) (local.get $p) (global.get $str_len) (global.get $id_project_path))
    (call $button_disabled (global.get $op_project_create) (global.get $lbl_project_create) (global.get $cls_btn) (global.get $op_project_create) (global.get $read_only))
    (call $button_disabled (global.get $op_project_import) (global.get $lbl_project_import) (global.get $cls_btn) (global.get $op_project_import) (global.get $read_only))
    (call $button (global.get $op_project_download) (global.get $lbl_project_download) (global.get $cls_btn) (global.get $op_project_download))
    (if (i32.eqz (local.get $entry))
      (then
        (local.set $p (call $state_str (global.get $key_project_dest) (call $strlen (global.get $key_project_dest)) (global.get $empty) (call $strlen (global.get $empty))))
        (call $input_text (global.get $id_project_dest) (global.get $cls_find_input) (global.get $lbl_project_dest) (local.get $p) (global.get $str_len) (global.get $id_project_dest))
        (call $button_disabled (global.get $op_project_move) (global.get $lbl_project_move) (global.get $cls_btn) (global.get $op_project_move) (global.get $read_only))
        (call $button_disabled (global.get $op_project_delete) (global.get $lbl_project_delete) (global.get $cls_btn) (global.get $op_project_delete) (global.get $read_only))))
    (call $button_disabled (global.get $op_source_commit) (global.get $lbl_project_commit) (global.get $cls_btn) (global.get $op_source_commit) (global.get $read_only))
    (if (call $state_bool (global.get $key_project_manifest) (call $strlen (global.get $key_project_manifest)) (i32.const 0))
      (then (call $button_disabled (global.get $op_project_tests) (global.get $lbl_project_tests) (global.get $cls_btn) (global.get $op_project_tests) (global.get $read_only))))
    (call $node_close)
    (call $node_open (global.get $id_project_branches_row) (global.get $tag_div) (global.get $cls_row))
    (call $node_text (global.get $lbl_branch_section) (global.get $tag_span) (global.get $cls_project_heading)
      (global.get $lbl_branch_section) (call $strlen (global.get $lbl_branch_section)))
    (local.set $branch (call $state_str (global.get $key_project_branch) (call $strlen (global.get $key_project_branch)) (global.get $empty) (i32.const 0)))
    (local.set $branch_len (global.get $str_len))
    (call $node_text (global.get $id_project_branch_label) (global.get $tag_span) (global.get $cls_muted) (local.get $branch) (local.get $branch_len))
    (local.set $p (call $state_str (global.get $key_project_branch_input) (call $strlen (global.get $key_project_branch_input)) (global.get $empty) (call $strlen (global.get $empty))))
    (call $input_text (global.get $id_project_branch_input) (global.get $cls_find_input) (global.get $lbl_project_branch) (local.get $p) (global.get $str_len) (global.get $id_project_branch_input))
    (call $button_disabled (global.get $op_project_branch_create) (global.get $lbl_project_branch_create) (global.get $cls_btn) (global.get $op_project_branch_create) (global.get $read_only))
    (call $button_disabled (global.get $op_project_branch_checkout) (global.get $lbl_project_branch_checkout) (global.get $cls_btn) (global.get $op_project_branch_checkout) (global.get $read_only))
    (call $button_disabled (global.get $op_project_branch_delete) (global.get $lbl_project_branch_delete) (global.get $cls_btn) (global.get $op_project_branch_delete) (global.get $read_only))
    (call $button_disabled (global.get $op_project_agent_mode)
      (select (global.get $lbl_project_direct) (global.get $lbl_project_fork)
        (call $state_bool (global.get $key_project_direct) (call $strlen (global.get $key_project_direct)) (i32.const 0)))
      (global.get $cls_btn) (global.get $op_project_agent_mode) (global.get $read_only))
    (call $node_close)
    (local.set $p (call $state_str (global.get $key_project_branches) (call $strlen (global.get $key_project_branches)) (global.get $empty) (call $strlen (global.get $empty))))
    (if (i32.eqz (call $streq (local.get $p) (global.get $str_len) (local.get $branch) (local.get $branch_len)))
      (then (call $node_text (global.get $id_project_branch_names) (global.get $tag_div) (global.get $cls_muted) (local.get $p) (global.get $str_len))))
    (call $node_close))

  (func $render_project_status
    (local $p i32)
    (local.set $p (call $state_str (global.get $key_project_error) (call $strlen (global.get $key_project_error)) (global.get $empty) (call $strlen (global.get $empty))))
    (call $child_sep)
    (call $out_cstr (global.get $project_status_open))
    (call $out_json (local.get $p) (global.get $str_len))
    (call $out_byte (i32.const 125)))

  (func $render_buffer_modeline (param $entry i32)
    (local $n i32) (local $label i32)
    (call $node_open (global.get $id_buffer_modeline) (global.get $tag_div) (global.get $id_buffer_modeline))
    (local.set $label (select (global.get $lbl_wat_mode) (global.get $lbl_file_mode) (local.get $entry)))
    (call $node_text (global.get $id_buffer_mode) (global.get $tag_span) (global.get $empty) (local.get $label) (call $strlen (local.get $label)))
    (if (local.get $entry)
      (then
        (local.set $n (call $copy_cstr (i32.const 114000) (global.get $lbl_ln)))
        (local.set $n (i32.add (local.get $n) (call $write_u32 (i32.add (i32.const 114000) (local.get $n)) (global.get $sel_line))))
        (i32.store8 (i32.add (i32.const 114000) (local.get $n)) (i32.const 58))
        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (local.set $n (i32.add (local.get $n) (call $write_u32 (i32.add (i32.const 114000) (local.get $n)) (global.get $sel_col))))
        (call $node_text (i32.const 75776) (global.get $tag_span) (global.get $cls_line_col) (i32.const 114000) (local.get $n))))
    (call $node_close))

  (func $render_editor
    (local $findp i32) (local $findn i32) (local $n i32) (local $path i32) (local $pathn i32) (local $entry i32)
    (local.set $path (call $state_str (global.get $key_project_selected) (call $strlen (global.get $key_project_selected)) (global.get $entry_path) (call $strlen (global.get $entry_path))))
    (local.set $pathn (global.get $str_len))
    (local.set $entry (call $str_cstr_eq (local.get $path) (local.get $pathn) (global.get $entry_path)))
    (call $node_open (global.get $id_editor) (global.get $tag_section) (global.get $cls_pane_editor))
    (call $node_open (i32.const 30208) (global.get $tag_div) (global.get $cls_source_label))
    (call $button (global.get $id_project_toggle) (global.get $lbl_project_files) (global.get $cls_btn) (global.get $id_project_toggle))
    (call $node_text (global.get $id_project_name) (global.get $tag_h1) (global.get $id_project_name) (local.get $path) (local.get $pathn))
    (if (local.get $entry)
      (then
        (local.set $findp (call $state_str (global.get $key_find) (call $strlen (global.get $key_find)) (global.get $empty) (i32.const 0)))
        (local.set $findn (global.get $str_len))
        (call $input_text (global.get $id_find) (global.get $cls_find_input) (global.get $lbl_find) (local.get $findp) (local.get $findn) (global.get $act_find))))
    (call $node_close)
    (if (global.get $project_open) (then (call $render_project_status)))
    (call $node_open (global.get $id_editor_layout) (global.get $tag_div) (global.get $id_editor_layout))
    (if (global.get $project_open) (then (call $render_project_panel (local.get $entry))))
    (call $node_open (global.get $id_source_buffer) (global.get $tag_div) (global.get $id_source_buffer))
    (local.set $n (call $copy_cstr (i32.const 114000) (global.get $cls_editor)))
    (if (call $state_bool (global.get $key_ui_softwrap) (call $strlen (global.get $key_ui_softwrap)) (i32.const 0))
      (then
        (i32.store8 (i32.add (i32.const 114000) (local.get $n)) (i32.const 32))
        (local.set $n (i32.add (local.get $n) (i32.const 1)))
        (local.set $n (i32.add (local.get $n) (call $copy_cstr (i32.add (i32.const 114000) (local.get $n)) (global.get $cls_soft_wrap))))))
    (if (local.get $entry)
      (then
        (call $textarea_buffer (global.get $buf_source) (i32.const 114000) (global.get $lbl_source) (global.get $empty) (global.get $buf_source) (global.get $workspace_counter) (global.get $id_editor) (i32.const 1))
        (if (i32.gt_s (call $host_state_size (global.get $key_host_diagnostics) (call $strlen (global.get $key_host_diagnostics))) (i32.const 2))
          (then
            (call $node_open (global.get $cls_diag_panel) (global.get $tag_div) (global.get $cls_diag_panel))
            (call $render_diag)
            (call $node_close))))
      (else
        (if (call $state_bool (global.get $key_project_binary) (call $strlen (global.get $key_project_binary)) (i32.const 0))
          (then (call $node_text (global.get $id_project_file) (global.get $tag_div) (global.get $cls_muted) (global.get $lbl_project_binary) (call $strlen (global.get $lbl_project_binary))))
          (else
            (call $textarea_buffer (global.get $id_project_file) (i32.const 114000) (global.get $id_project_file) (global.get $empty) (global.get $id_project_file) (i32.const 1) (global.get $id_editor) (i32.const 0))))))
    (call $render_buffer_modeline (local.get $entry))
    (call $node_close)
    (call $node_close)
    (call $node_close))

  (func $render_active_model
    (local $p i32) (local $n i32) (local $i i32) (local $end i32) (local $b1 i32) (local $b2 i32) (local $b3 i32)
    (local $idp i32) (local $idn i32) (local $labelp i32) (local $labeln i32)
    (local $modelp i32) (local $modeln i32) (local $selp i32) (local $seln i32)
    (local $selmp i32) (local $selmn i32) (local $out i32) (local $outn i32)
    (local.set $selmp (call $state_str (global.get $key_agent_model) (call $strlen (global.get $key_agent_model)) (global.get $empty) (i32.const 0)))
    (local.set $selmn (global.get $str_len))
    (if (i32.eqz (local.get $selmn))
      (then
        (if (call $has_connections)
          (then
            (call $node_text (global.get $id_active_model) (global.get $tag_span) (global.get $cls_muted) (global.get $msg_default_model) (call $strlen (global.get $msg_default_model)))))
        (return)))
    (local.set $labelp (i32.const 0))
    (local.set $p (call $state_str (global.get $key_host_models) (call $strlen (global.get $key_host_models)) (i32.const 0) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (local.set $selp (call $state_str (global.get $key_agent_connection) (call $strlen (global.get $key_agent_connection)) (global.get $empty) (i32.const 0)))
    (local.set $seln (global.get $str_len))
    (if (i32.eqz (local.get $p)) (then (local.set $n (i32.const 0))))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $end (call $line_end (local.get $p) (local.get $n) (local.get $i)))
        (local.set $b1 (call $bar_at (local.get $p) (local.get $i) (local.get $end)))
        (block $skip
          (br_if $skip (i32.ge_u (local.get $b1) (local.get $end)))
          (local.set $b2 (call $bar_at (local.get $p) (i32.add (local.get $b1) (i32.const 1)) (local.get $end)))
          (br_if $skip (i32.ge_u (local.get $b2) (local.get $end)))
          (local.set $b3 (call $bar_at (local.get $p) (i32.add (local.get $b2) (i32.const 1)) (local.get $end)))
          (br_if $skip (i32.ge_u (local.get $b3) (local.get $end)))
          (local.set $idp (i32.add (local.get $p) (i32.add (local.get $b1) (i32.const 1))))
          (local.set $idn (i32.sub (local.get $b2) (i32.add (local.get $b1) (i32.const 1))))
          (local.set $labelp (i32.add (local.get $p) (i32.add (local.get $b2) (i32.const 1))))
          (local.set $labeln (i32.sub (local.get $b3) (i32.add (local.get $b2) (i32.const 1))))
          (local.set $modelp (i32.add (local.get $p) (i32.add (local.get $b3) (i32.const 1))))
          (local.set $modeln (i32.sub (local.get $end) (i32.add (local.get $b3) (i32.const 1))))
          (if (i32.and
                (call $streq (local.get $modelp) (local.get $modeln) (local.get $selmp) (local.get $selmn))
                (i32.and (i32.gt_u (local.get $seln) (i32.const 0)) (call $streq (local.get $idp) (local.get $idn) (local.get $selp) (local.get $seln))))
            (then (br $done))))
        (local.set $labelp (i32.const 0))
        (local.set $i (i32.add (local.get $end) (i32.const 1)))
        (br $loop)))
    (local.set $outn (call $copy_range (i32.const 107000) (global.get $lbl_model) (call $strlen (global.get $lbl_model))))
    (if (local.get $labelp)
      (then
        (local.set $outn (i32.add (local.get $outn) (call $copy_range (i32.add (i32.const 107000) (local.get $outn)) (local.get $labelp) (local.get $labeln))))
        (local.set $outn (i32.add (local.get $outn) (call $copy_range (i32.add (i32.const 107000) (local.get $outn)) (global.get $lbl_model_sep) (call $strlen (global.get $lbl_model_sep)))))))
    (local.set $outn (i32.add (local.get $outn) (call $copy_range (i32.add (i32.const 107000) (local.get $outn)) (local.get $selmp) (local.get $selmn))))
    (call $node_text (global.get $id_active_model) (global.get $tag_span) (global.get $cls_muted) (i32.const 107000) (local.get $outn)))

  (func $has_connections (result i32)
    (local $p i32)
    (local.set $p (call $state_str (global.get $key_host_connections) (call $strlen (global.get $key_host_connections)) (global.get $empty) (i32.const 0)))
    (i32.gt_u (global.get $str_len) (i32.const 0)))

  (func $render_agent_hint
    (if (i32.eqz (call $has_connections))
      (then
        (call $node_open (global.get $id_agent_hint) (global.get $tag_div) (global.get $cls_agent_hint))
        (call $node_text (global.get $id_agent_hint_text) (global.get $tag_span) (global.get $empty) (global.get $msg_connect_model) (call $strlen (global.get $msg_connect_model)))
        (call $button (global.get $id_agent_settings) (global.get $lbl_setup_provider) (global.get $cls_btn) (global.get $id_settings))
        (call $node_close))))

  (func $render_agent
    (call $node_open (i32.const 30976) (global.get $tag_section) (global.get $cls_agent_panel))
    (call $node_open (i32.const 31232) (global.get $tag_div) (global.get $cls_agent_head))
    (call $node_text (global.get $lbl_agent)
      (if (result i32) (i32.eq (call $mode) (i32.const 2))
        (then (global.get $tag_h1))
        (else (global.get $tag_h2)))
      (global.get $cls_app_title) (global.get $lbl_agent) (call $strlen (global.get $lbl_agent)))
    (call $render_active_model)
    (call $button (global.get $id_agent_close) (global.get $lbl_close) (global.get $cls_btn) (global.get $act_close_agent))
    (call $node_close)
    (call $render_agent_hint)
    (call $node_open_auto (global.get $id_agent_list) (global.get $tag_div) (global.get $cls_transcript))
    (call $render_transcript)
    (call $render_activity)
    (call $node_close)
    (call $node_open (i32.const 37376) (global.get $tag_div) (global.get $cls_composer))
    (call $textarea_buffer (global.get $buf_composer) (global.get $cls_composer_box) (global.get $lbl_describe_change) (global.get $lbl_describe_change) (global.get $buf_composer) (i32.const 1) (i32.const 37376) (i32.const 0))
    (call $node_open (i32.const 32512) (global.get $tag_div) (global.get $cls_row))
    (if (i32.or
          (i32.or (i32.or (global.get $read_only) (global.get $recovery)) (call $agent_working))
          (i32.eqz (call $has_connections)))
      (then (call $button_disabled (global.get $id_composer_send) (global.get $lbl_send) (global.get $cls_btn_primary) (global.get $act_send) (i32.const 1)))
      (else (call $button (global.get $id_composer_send) (global.get $lbl_send) (global.get $cls_btn_primary) (global.get $act_send))))
    (if (call $agent_working)
      (then (call $button_disabled (global.get $id_composer_stop) (global.get $lbl_stop) (global.get $cls_btn_danger) (i32.const 21504) (global.get $read_only)))
      (else (call $button_disabled (global.get $id_composer_stop) (global.get $lbl_stop) (global.get $cls_btn_danger) (i32.const 21504) (i32.const 1))))
    (call $node_close)
    (call $node_close)
    (call $node_close))

  (func $status_dot (param $cls i32)
    (call $node_open (global.get $id_status_dot) (global.get $tag_span) (local.get $cls))
    (call $node_close))

  (func $render_footer
    (local $p i32) (local $n i32) (local $len i32) (local $mode i32) (local $label i32)
    (call $node_open (global.get $cls_foot) (global.get $tag_footer) (global.get $cls_foot))
    (local.set $mode (call $mode))
    (local.set $label (global.get $lbl_preview))
    (if (i32.eq (local.get $mode) (i32.const 1)) (then (local.set $label (global.get $lbl_edit))))
    (if (i32.eq (local.get $mode) (i32.const 2)) (then (local.set $label (global.get $lbl_agent))))
    (call $node_text (global.get $cls_mode_name) (global.get $tag_span) (global.get $cls_mode_name) (local.get $label) (call $strlen (local.get $label)))
    (local.set $p (call $state_str (global.get $key_host_status) (call $strlen (global.get $key_host_status)) (global.get $val_saved) (call $strlen (global.get $val_saved))))
    (local.set $n (global.get $str_len))
    (if (global.get $read_only)
      (then
        (call $status_dot (global.get $cls_status_dot_muted))
        (call $node_text (global.get $id_status) (global.get $tag_span) (global.get $cls_status) (global.get $lbl_readonly) (call $strlen (global.get $lbl_readonly))))
      (else
        (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $val_saving))
          (then
            (call $status_dot (global.get $cls_status_dot_muted))
            (call $node_text (global.get $id_status) (global.get $tag_span) (global.get $cls_status) (global.get $st_saving) (call $strlen (global.get $st_saving))))
          (else
            (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $val_unsaved))
              (then
                (call $status_dot (global.get $cls_status_dot_warn))
                (call $node_text (global.get $id_status) (global.get $tag_span) (global.get $cls_status) (global.get $st_unsaved) (call $strlen (global.get $st_unsaved))))
              (else
                (call $status_dot (global.get $cls_status_dot))
                (call $node_text (global.get $id_status) (global.get $tag_span) (global.get $cls_status) (global.get $st_saved) (call $strlen (global.get $st_saved)))))))))
    (local.set $len (call $copy_cstr (i32.const 114000) (global.get $lbl_running_rev)))
    (local.set $len (i32.add (local.get $len) (call $write_u32 (i32.add (i32.const 114000) (local.get $len)) (global.get $active_revision))))
    (call $node_text (global.get $id_rev) (global.get $tag_span) (global.get $cls_muted) (i32.const 114000) (local.get $len))
    (call $node_open (global.get $id_mode_spacer) (global.get $tag_span) (global.get $cls_bar_spacer))
    (call $node_close)
    (call $button (global.get $id_commands) (global.get $lbl_commands) (global.get $cls_btn) (global.get $id_commands))
    (call $node_text (global.get $id_command_hint) (global.get $tag_span) (global.get $id_command_hint) (global.get $lbl_command_hint) (call $strlen (global.get $lbl_command_hint)))
    (call $button (global.get $lbl_activity) (global.get $lbl_activity) (global.get $cls_btn) (i32.const 80384))
    (call $node_close))

  (func $menu_item (param $id i32) (param $label i32) (param $action i32)
    (call $button_disabled (local.get $id) (local.get $label) (global.get $cls_menu_item) (local.get $action)
      (if (result i32) (global.get $read_only)
        (then (call $mutating (local.get $action) (call $strlen (local.get $action))))
        (else (i32.const 0)))))

  (func $render_workspace_list
    (local $p i32) (local $n i32) (local $start i32) (local $end i32)
    (local $bar i32) (local $count i32) (local $name i32) (local $label i32)
    (local.set $p (call $state_str (global.get $key_host_workspaces) (call $strlen (global.get $key_host_workspaces)) (global.get $empty) (i32.const 0)))
    (local.set $n (global.get $str_len))
    (if (i32.eqz (local.get $p)) (then (return)))
    (block $done
      (loop $outer
        (br_if $done (i32.ge_u (local.get $start) (local.get $n)))
        (local.set $end (local.get $start))
        (block $line_end
          (loop $scan
            (br_if $line_end (i32.ge_u (local.get $end) (local.get $n)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $end))) (i32.const 10))
              (then (br $line_end)))
            (local.set $end (i32.add (local.get $end) (i32.const 1)))
            (br $scan)))
        (local.set $bar (local.get $start))
        (block $bar_done
          (loop $bar_scan
            (br_if $bar_done (i32.ge_u (local.get $bar) (local.get $end)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $bar))) (i32.const 124))
              (then (br $bar_done)))
            (local.set $bar (i32.add (local.get $bar) (i32.const 1)))
            (br $bar_scan)))
        (if (i32.lt_u (local.get $bar) (local.get $end))
          (then
            (local.set $name (i32.add (local.get $bar) (i32.const 1)))
            (local.set $label (call $app_alloc (i32.add (i32.sub (local.get $end) (local.get $name)) (i32.const 1))))
            (if (local.get $label)
              (then
                (drop (call $copy_range (local.get $label) (i32.add (local.get $p) (local.get $name)) (i32.sub (local.get $end) (local.get $name))))
                (call $menu_item
                  (call $temp_id (global.get $act_switch_prefix) (local.get $count))
                  (local.get $label)
                  (call $temp_id (global.get $act_switch_prefix) (local.get $count)))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (local.set $start (i32.add (local.get $end) (i32.const 1)))
        (br $outer))))

  (func $ascii_lower (param $byte i32) (result i32)
    (if (result i32) (i32.and (i32.ge_u (local.get $byte) (i32.const 65)) (i32.le_u (local.get $byte) (i32.const 90)))
      (then (i32.add (local.get $byte) (i32.const 32)))
      (else (local.get $byte))))

  (func $command_matches (param $label i32) (result i32)
    (local $query i32) (local $last i32) (local $start i32) (local $offset i32)
    (local.set $query (global.get $command_length))
    (if (i32.eqz (local.get $query)) (then (return (i32.const 1))))
    (local.set $last (i32.sub (call $strlen (local.get $label)) (local.get $query)))
    (block $miss
      (loop $scan
        (br_if $miss (i32.gt_s (local.get $start) (local.get $last)))
        (local.set $offset (i32.const 0))
        (block $different
          (loop $compare
            (if (i32.eq (local.get $offset) (local.get $query)) (then (return (i32.const 1))))
            (br_if $different
              (i32.ne
                (call $ascii_lower (i32.load8_u (i32.add (local.get $label) (i32.add (local.get $start) (local.get $offset)))))
                (call $ascii_lower (i32.load8_u (i32.add (global.get $command_buffer) (local.get $offset))))))
            (local.set $offset (i32.add (local.get $offset) (i32.const 1)))
            (br $compare)))
        (local.set $start (i32.add (local.get $start) (i32.const 1)))
        (br $scan)))
    (i32.const 0))

  (func $command_item (param $label i32) (param $action i32)
    (if (i32.eqz (call $command_matches (local.get $label))) (then (return)))
    (if (i32.and (global.get $read_only) (call $mutating (local.get $action) (call $strlen (local.get $action)))) (then (return)))
    (if (i32.eqz (global.get $first_command)) (then (global.set $first_command (local.get $action))))
    (call $menu_item (call $temp_id (global.get $id_command_item) (local.get $action)) (local.get $label) (local.get $action)))

  (func $render_commands
    (global.set $first_command (i32.const 0))
    (call $child_sep)
    (call $out_cstr (global.get $command_menu_open))
    (call $children_begin)
    (call $child_sep)
    (call $out_cstr (global.get $command_form_open))
    (call $children_begin)
    (call $input_text (global.get $id_command_query) (global.get $id_command_query) (global.get $lbl_command_query)
      (global.get $command_buffer) (global.get $command_length) (global.get $id_command_query))
    (call $node_close)
    (call $node_open (global.get $id_command_results) (global.get $tag_div) (global.get $id_command_results))
    (call $command_item (global.get $lbl_view) (global.get $action_view))
    (call $command_item (global.get $lbl_edit) (global.get $action_edit))
    (call $command_item (global.get $lbl_run) (global.get $action_run))
    (call $command_item (global.get $lbl_agent) (global.get $action_agent))
    (call $command_item (global.get $lbl_history) (global.get $id_history))
    (call $command_item (global.get $lbl_check) (global.get $id_check))
    (call $command_item (global.get $lbl_restart) (global.get $id_restart))
    (call $command_item (global.get $lbl_settings) (global.get $id_settings))
    (call $command_item (global.get $lbl_activity) (global.get $id_activity))
    (call $command_item (global.get $lbl_soft_wrap) (global.get $id_soft_wrap))
    (call $command_item (global.get $lbl_compact) (global.get $id_compact))
    (call $command_item (global.get $lbl_recovery) (global.get $id_recovery_open))
    (if (i32.eqz (global.get $first_command))
      (then (call $node_text (global.get $id_command_empty) (global.get $tag_div) (global.get $cls_empty)
        (global.get $msg_no_commands) (call $strlen (global.get $msg_no_commands)))))
    (call $node_close)
    (call $node_close))

  (func $render_menu
    (local $m i32)
    (local.set $m (global.get $menu))
    (if (i32.eqz (local.get $m)) (then (return)))
    (call $click_div (global.get $cls_menu_backdrop) (global.get $cls_menu_backdrop) (global.get $id_close_panel))
    (if (i32.eq (local.get $m) (i32.const 5)) (then (call $render_commands) (return)))
    (if (i32.eq (local.get $m) (i32.const 1))
      (then (call $node_open (i32.const 24832) (global.get $tag_div) (global.get $cls_menu)))
      (else (call $node_open (i32.const 24832) (global.get $tag_div) (global.get $cls_menu_right))))
    (if (i32.eq (local.get $m) (i32.const 1))
      (then
        (call $render_workspace_list)
        (call $menu_item (global.get $id_new) (global.get $lbl_new) (global.get $id_new))
        (call $menu_item (global.get $id_rename) (global.get $lbl_rename) (global.get $id_rename))
        (call $menu_item (global.get $id_export) (global.get $lbl_export) (global.get $id_export))
        (call $menu_item (global.get $id_import) (global.get $lbl_import) (global.get $id_import))
        (call $menu_item (global.get $id_open_history) (global.get $lbl_history) (global.get $id_history))))
    (if (i32.eq (local.get $m) (i32.const 4))
      (then
        (call $menu_item (global.get $id_open_history) (global.get $lbl_history) (global.get $id_history))
        (call $menu_item (global.get $id_check) (global.get $lbl_check) (global.get $id_check))
        (call $menu_item (global.get $id_restart) (global.get $lbl_restart) (global.get $id_restart))
        (call $menu_item (global.get $id_settings) (global.get $lbl_settings) (global.get $id_settings))
        (call $menu_item (global.get $id_activity) (global.get $lbl_activity) (global.get $id_activity))
        (call $menu_item (global.get $id_recovery_open) (global.get $lbl_recovery) (global.get $id_recovery_open))
        (call $menu_item (global.get $id_restore_data) (global.get $lbl_restore_data) (global.get $id_restore_data))
        (call $menu_item (global.get $id_undo) (global.get $lbl_undo) (global.get $id_undo))
        (call $menu_item (global.get $id_compact) (global.get $lbl_compact) (global.get $id_compact))
        (call $menu_item (global.get $id_soft_wrap) (global.get $lbl_soft_wrap) (global.get $id_soft_wrap))))
    (call $node_close))

  (func $render_panel
    (if (i32.eqz (global.get $panel)) (then (return)))
    (call $click_div (global.get $cls_panel_backdrop) (global.get $cls_panel_backdrop) (global.get $id_close_panel))
    (call $node_open (global.get $id_panel) (global.get $tag_div) (global.get $cls_panel))
    (call $node_open (global.get $id_panel_title) (global.get $tag_div) (global.get $cls_row))
    (if (i32.eq (global.get $panel) (i32.const 1))
      (then (call $node_text (i32.const 20224) (global.get $tag_span) (global.get $cls_app_title) (global.get $lbl_history) (call $strlen (global.get $lbl_history)))))
    (if (i32.eq (global.get $panel) (i32.const 2))
      (then (call $node_text (i32.const 20480) (global.get $tag_span) (global.get $cls_app_title) (global.get $lbl_settings) (call $strlen (global.get $lbl_settings)))))
    (if (i32.eq (global.get $panel) (i32.const 3))
      (then
        (call $node_text (global.get $id_activity_panel_title) (global.get $tag_span) (global.get $cls_app_title) (global.get $lbl_activity) (call $strlen (global.get $lbl_activity)))
        (call $button (global.get $id_clear_activity) (global.get $lbl_clear) (global.get $cls_btn) (global.get $id_clear_activity))))
    (call $button (global.get $id_panel_close) (global.get $lbl_close) (global.get $cls_btn) (global.get $id_close_panel))
    (call $node_close)
    (if (i32.eq (global.get $panel) (i32.const 1))
      (then
        (call $node_open (global.get $id_panel_body) (global.get $tag_div) (global.get $cls_column))
        (call $render_history)
        (call $render_diff)
        (call $node_close)))
    (if (i32.eq (global.get $panel) (i32.const 2))
      (then
        (call $node_open (global.get $id_panel_body) (global.get $tag_div) (global.get $cls_column))
        (call $render_connections)
        (call $node_close)))
    (if (i32.eq (global.get $panel) (i32.const 3))
      (then
        (call $node_open_auto (global.get $id_panel_body) (global.get $tag_div) (global.get $cls_transcript))
        (call $render_activity_logs)
        (call $node_close)))
    (call $node_close))

  (func $render_dialog
    (if (i32.eqz (call $state_bool (global.get $key_ui_dialog) (call $strlen (global.get $key_ui_dialog)) (i32.const 0)))
      (then (return)))
    (call $child_sep)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_id))
    (call $out_json (global.get $id_rename_dialog) (call $strlen (global.get $id_rename_dialog)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_tag))
    (call $out_json (global.get $tag_dialog) (call $strlen (global.get $tag_dialog)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_attrs))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_class))
    (call $out_json (global.get $cls_card) (call $strlen (global.get $cls_card)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $attr_aria_label))
    (call $out_json (global.get $lbl_rename) (call $strlen (global.get $lbl_rename)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_props))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_open))
    (call $out_str (global.get $val_true) (call $strlen (global.get $val_true)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_events))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $ev_cancel))
    (call $out_json (global.get $id_rename_cancel) (call $strlen (global.get $id_rename_cancel)))
    (call $out_byte (i32.const 125))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_children))
    (call $out_byte (i32.const 91))
    (call $children_begin)
    (call $node_text (global.get $lbl_rename) (global.get $tag_h1) (global.get $cls_app_title) (global.get $lbl_rename) (call $strlen (global.get $lbl_rename)))
    (call $textarea_buffer (global.get $id_rename_input) (global.get $cls_composer_box) (global.get $lbl_rename) (global.get $lbl_rename) (global.get $buf_workspace_name) (i32.const 1) (global.get $id_rename_input) (i32.const 0))
    (call $node_open (global.get $lbl_save) (global.get $tag_div) (global.get $cls_row))
    (call $button (global.get $id_rename_save) (global.get $lbl_save) (global.get $cls_btn_primary) (global.get $id_rename_save))
    (call $button (global.get $id_rename_cancel) (global.get $lbl_cancel) (global.get $cls_btn) (global.get $id_rename_cancel))
    (call $node_close)
    (call $children_end)
    (call $out_byte (i32.const 125)))

  (func $render_main
    (local $mode i32)
    (local.set $mode (call $mode))
    (call $node_open (global.get $id_main) (global.get $tag_main) (global.get $cls_main))
    (if (global.get $recovery)
      (then
        (call $node_open (global.get $cls_recovery_banner) (global.get $tag_div) (global.get $cls_recovery_banner))
        (call $node_text (global.get $lbl_recovery) (global.get $tag_span) (global.get $cls_warning) (global.get $msg_agent_paused) (call $strlen (global.get $msg_agent_paused)))
        (call $button (global.get $id_recover_boot) (global.get $lbl_recovery) (global.get $cls_btn) (global.get $op_recover))
        (call $node_close)))
    (if (i32.eqz (local.get $mode)) (then (call $render_app)))
    (if (i32.eq (local.get $mode) (i32.const 1)) (then (call $render_editor)))
    (if (i32.eq (local.get $mode) (i32.const 2)) (then (call $render_agent)))
    (if (i32.and (call $agent_open) (i32.ne (local.get $mode) (i32.const 2))) (then (call $render_agent)))
    (call $render_panel)
    (call $render_menu)
    (call $render_dialog)
    (call $node_close))

  (func $render_startup_failure
    (call $node_open (global.get $id_root) (global.get $tag_main) (global.get $cls_startup))
    (call $node_text (global.get $id_app_title) (global.get $tag_h1) (global.get $empty)
      (global.get $startup_title) (call $strlen (global.get $startup_title)))
    (call $node_text (global.get $id_app_note) (global.get $tag_p) (global.get $empty)
      (global.get $startup_copy) (call $strlen (global.get $startup_copy)))
    (call $child_sep)
    (call $out_cstr (global.get $startup_link_node))
    (call $node_close))

  (func $render_focus
    (local $path i32)
    (if (global.get $menu)
      (then (call $out_cstr (global.get $focus_menu)))
      (else (if (global.get $panel) (then (call $out_cstr (global.get $focus_panel))))))
    (if (global.get $find_focused)
      (then
        (global.set $find_focused (i32.const 0))
        (local.set $path (call $state_str (global.get $key_project_selected) (call $strlen (global.get $key_project_selected))
          (global.get $entry_path) (call $strlen (global.get $entry_path))))
        (if (call $str_cstr_eq (local.get $path) (global.get $str_len) (global.get $entry_path))
          (then (call $out_cstr (global.get $focus_source_find)))))))

  (func $render_workspace
    (local $mode i32) (local $open i32)
    (call $node_open_dyn (global.get $id_root) (global.get $tag_div))
    (call $out_cstr (global.get $cls_workbench))
    (local.set $mode (call $mode))
    (call $out_byte (i32.const 32))
    (if (i32.eqz (local.get $mode)) (then (call $out_cstr (global.get $cls_mode_view))))
    (if (i32.eq (local.get $mode) (i32.const 1)) (then (call $out_cstr (global.get $cls_mode_edit))))
    (if (i32.eq (local.get $mode) (i32.const 2)) (then (call $out_cstr (global.get $cls_mode_agent))))
    (local.set $open (call $agent_open))
    (if (local.get $open) (then (call $out_byte (i32.const 32)) (call $out_cstr (global.get $cls_agent_open))))
    (call $node_open_dyn_end)
    (call $render_header)
    (call $render_main)
    (call $render_footer)
    (call $node_close))

  (func $render_shortcuts
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_shortcuts))
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_ctrl_enter))
    (call $out_json (global.get $action_run) (call $strlen (global.get $action_run)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_ctrl_s))
    (call $out_json (global.get $op_source_commit) (call $strlen (global.get $op_source_commit)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_ctrl_f))
    (call $out_json (global.get $act_find) (call $strlen (global.get $act_find)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_alt_x))
    (call $out_json (global.get $id_commands) (call $strlen (global.get $id_commands)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_escape))
    (call $out_json (global.get $id_close_panel) (call $strlen (global.get $id_close_panel)))
    (call $out_byte (i32.const 125)))

  (func $render
    (local $failed i32)
    (local.set $failed (call $host_flag (global.get $key_host_startup_failed)))
    (global.set $view_counter (i32.add (global.get $view_counter) (i32.const 1)))
    (call $out_reset)
    (call $out_byte (i32.const 123))
    (call $out_key (global.get $key_view_counter))
    (call $out_i32 (global.get $view_counter))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_view_title))
    (call $out_json (global.get $lbl_wordmark) (global.get $len_ui_title))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_root))
    (if (local.get $failed)
      (then (call $render_startup_failure))
      (else (call $render_workspace)))
    (call $out_byte (i32.const 44))
    (call $out_key (global.get $key_styles))
    (call $out_str (i32.const 131072) (call $stylesheet_len))
    (if (i32.eqz (local.get $failed))
      (then
        (call $render_shortcuts)
        (call $render_focus)))
    (call $out_byte (i32.const 125)))

  ;; ---------------------------------------------------------------------------
  ;; Asynchronous operation envelopes
  ;; ---------------------------------------------------------------------------
  (func $sb_key (param $p i32)
    (call $sb_byte (i32.const 34))
    (call $sb_cstr (local.get $p))
    (call $sb_byte (i32.const 34))
    (call $sb_byte (i32.const 58)))

  (func $req_begin (param $op i32)
    (call $sb_reset)
    (call $sb_byte (i32.const 123))
    (call $sb_key (global.get $field_op))
    (call $sb_json_string (local.get $op) (call $strlen (local.get $op))))

  (func $req_end (result i32)
    (call $sb_byte (i32.const 125))
    (call $host_request (global.get $sb_base) (global.get $sb_len)))

  (func $submit_simple (param $op i32) (result i32)
    (call $req_begin (local.get $op))
    (call $req_end))

  (func $submit_agent_turn (param $input i32) (param $inputLen i32) (param $cont i32) (result i32)
    (local $p i32)
    (call $req_begin (global.get $op_agent_turn))
    (local.set $p (call $state_str (global.get $key_agent_session) (call $strlen (global.get $key_agent_session)) (i32.const 0) (i32.const 0)))
    (if (i32.and (local.get $p) (i32.gt_u (global.get $str_len) (i32.const 0)))
      (then
        (call $sb_byte (i32.const 44))
        (call $sb_key (global.get $field_session))
        (call $sb_json_string (local.get $p) (global.get $str_len))))
    (if (local.get $cont)
      (then
        (call $sb_byte (i32.const 44))
        (call $sb_key (global.get $key_continue))
        (call $sb_str (global.get $val_true) (call $strlen (global.get $val_true))))
      (else
        (call $sb_byte (i32.const 44))
        (call $sb_key (global.get $key_input))
        (call $sb_json_string (local.get $input) (local.get $inputLen))))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_tools))
    (call $sb_str (global.get $tools_json) (call $strlen (global.get $tools_json)))
    (local.set $p (call $state_str (global.get $key_agent_connection) (call $strlen (global.get $key_agent_connection)) (i32.const 0) (i32.const 0)))
    (if (i32.and (local.get $p) (i32.gt_u (global.get $str_len) (i32.const 0)))
      (then
        (call $sb_byte (i32.const 44))
        (call $sb_key (global.get $key_connection))
        (call $sb_json_string (local.get $p) (global.get $str_len))))
    (local.set $p (call $state_str (global.get $key_agent_model) (call $strlen (global.get $key_agent_model)) (i32.const 0) (i32.const 0)))
    (if (i32.and (local.get $p) (i32.gt_u (global.get $str_len) (i32.const 0)))
      (then
        (call $sb_byte (i32.const 44))
        (call $sb_key (global.get $key_model))
        (call $sb_json_string (local.get $p) (global.get $str_len))))
    (call $req_end))

  (func $submit_connection (result i32)
    (local $prov i32)
    (call $req_begin (global.get $op_agent_connection))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $field_provider))
    (local.set $prov (i32.add (i32.const 122560) (i32.mul (global.get $sel_provider) (i32.const 128))))
    (if (i32.eq (global.get $sel_provider) (i32.const 7))
      (then (local.set $prov (global.get $val_p_opencode))))
    (if (i32.eq (global.get $sel_provider) (i32.const 8))
      (then (local.set $prov (global.get $val_p_opencode_go))))
    (if (i32.eq (global.get $sel_provider) (i32.const 9))
      (then (local.set $prov (global.get $val_p_ollama_cloud))))
    (call $sb_json_string (local.get $prov) (call $strlen (local.get $prov)))
    (call $req_end))

  (func $submit_agent_tool (param $callId i32) (param $callLen i32) (param $name i32) (param $nameLen i32) (param $args i32) (param $argsLen i32) (result i32)
    (local $p i32)
    (call $req_begin (global.get $op_agent_tool))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $field_session))
    (local.set $p (call $state_str (global.get $key_agent_session) (call $strlen (global.get $key_agent_session)) (global.get $empty) (i32.const 0)))
    (call $sb_json_string (local.get $p) (global.get $str_len))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_call_id))
    (call $sb_json_string (local.get $callId) (local.get $callLen))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $prop_name))
    (call $sb_json_string (local.get $name) (local.get $nameLen))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_args))
    (call $sb_json_string (local.get $args) (local.get $argsLen))
    (call $req_end))

  (func $submit_source_search (param $query i32) (param $n i32) (result i32)
    (call $req_begin (global.get $op_source_search))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_query))
    (call $sb_json_string (local.get $query) (local.get $n))
    (call $req_end))

  (func $submit_switch (param $index i32) (result i32)
    (call $req_begin (global.get $op_switch_workspace))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_index))
    (call $sb_i32 (local.get $index))
    (call $req_end))

  (func $submit_restore (param $rev i32) (param $data i32) (result i32)
    (call $req_begin (global.get $op_history_restore))
    (if (i32.gt_s (local.get $rev) (i32.const 0))
      (then
        (call $sb_byte (i32.const 44))
        (call $sb_key (global.get $key_source_revision))
        (call $sb_i32 (local.get $rev))))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_data_policy))
    (if (local.get $data)
      (then (call $sb_json_string (global.get $val_restore_checkpoint) (call $strlen (global.get $val_restore_checkpoint))))
      (else (call $sb_json_string (global.get $val_preserve) (call $strlen (global.get $val_preserve)))))
    (call $req_end))

  (func $submit_diff (param $rev i32) (result i32)
    (call $req_begin (global.get $op_history_diff))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_from_revision))
    (call $sb_i32 (local.get $rev))
    (call $sb_byte (i32.const 44))
    (call $sb_key (global.get $key_to_revision))
    (call $sb_i32 (global.get $active_revision))
    (call $req_end))

  ;; ---------------------------------------------------------------------------
  ;; Event payload access
  ;; ---------------------------------------------------------------------------
  (func $read_buffer (param $handle i32) (param $dest i32) (param $max i32) (result i32)
    (local $size i32) (local $n i32)
    (local.set $size (call $host_buffer_size (local.get $handle)))
    (if (i32.lt_s (local.get $size) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.gt_u (local.get $size) (local.get $max)) (then (local.set $size (local.get $max))))
    (local.set $n (call $host_buffer_read (local.get $handle) (i32.const 0) (local.get $dest) (local.get $size)))
    (if (i32.lt_s (local.get $n) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.lt_u (local.get $n) (local.get $max))
      (then (i32.store8 (i32.add (local.get $dest) (local.get $n)) (i32.const 0))))
    (local.get $n))

  (func $find_prefixed_line (param $p i32) (param $n i32) (param $prefix i32) (result i32)
    (local $i i32) (local $pl i32) (local $j i32) (local $ok i32)
    (local.set $pl (call $strlen (local.get $prefix)))
    (block $done
      (loop $outer
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (local.set $ok (i32.const 1))
        (if (i32.gt_u (i32.add (local.get $i) (local.get $pl)) (local.get $n))
          (then (local.set $ok (i32.const 0))))
        (if (local.get $ok)
          (then
            (local.set $j (i32.const 0))
            (block $mismatch
              (block $cmpdone
                (loop $cmp
                  (if (i32.ge_u (local.get $j) (local.get $pl))
                    (then (br $cmpdone)))
                  (if (i32.ne
                        (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (local.get $j))))
                        (i32.load8_u (i32.add (local.get $prefix) (local.get $j))))
                    (then (br $mismatch)))
                  (local.set $j (i32.add (local.get $j) (i32.const 1)))
                  (br $cmp)))
              (local.set $i (i32.add (local.get $i) (local.get $pl)))
              (local.set $j (local.get $i))
              (block $line_end
                (loop $scan
                  (br_if $line_end (i32.ge_u (local.get $j) (local.get $n)))
                  (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $j))) (i32.const 10))
                    (then (br $line_end)))
                  (local.set $j (i32.add (local.get $j) (i32.const 1)))
                  (br $scan)))
              (global.set $str_len (i32.sub (local.get $j) (local.get $i)))
              (return (i32.add (local.get $p) (local.get $i))))))
        (block $skip
          (loop $next
            (br_if $skip (i32.ge_u (local.get $i) (local.get $n)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 10))
              (then (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $skip)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $next)))
        (br $outer)))
    (i32.const 0))

  (func $find_nth_call (param $p i32) (param $n i32) (param $index i32) (result i32)
    (local $i i32) (local $count i32) (local $j i32)
    (block $done
      (loop $outer
        (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
        (if (i32.and
              (i32.ge_u (i32.sub (local.get $n) (local.get $i)) (i32.const 5))
              (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 67)))
          (then
            (if (i32.and
                  (i32.and
                    (i32.eq (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.const 1)))) (i32.const 65))
                    (i32.and
                      (i32.eq (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.const 2)))) (i32.const 76))
                      (i32.eq (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.const 3)))) (i32.const 76))))
                  (i32.eq (i32.load8_u (i32.add (local.get $p) (i32.add (local.get $i) (i32.const 4)))) (i32.const 9)))
              (then
                (if (i32.eq (local.get $count) (local.get $index))
                  (then (return (local.get $i))))
                (local.set $count (i32.add (local.get $count) (i32.const 1)))))))
        (block $skip
          (loop $next
            (br_if $skip (i32.ge_u (local.get $i) (local.get $n)))
            (if (i32.eq (i32.load8_u (i32.add (local.get $p) (local.get $i))) (i32.const 10))
              (then (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $skip)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $next)))
        (br $outer)))
    (i32.const 0))

  (func $copy_range (param $dest i32) (param $src i32) (param $n i32) (result i32)
    (memory.copy (local.get $dest) (local.get $src) (local.get $n))
    (i32.store8 (i32.add (local.get $dest) (local.get $n)) (i32.const 0))
    (local.get $n))

  (func $process_call (param $index i32)
    (local $buf i32) (local $n i32) (local $start i32) (local $end i32) (local $tab1 i32) (local $tab2 i32) (local $hand i32)
    (if (global.get $recovery) (then (return)))
    (if (i32.eqz (global.get $agent_buf)) (then (return)))
    (local.set $n (call $host_buffer_size (global.get $agent_buf)))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $buf (call $app_alloc (local.get $n)))
    (if (i32.eqz (local.get $buf)) (then (return)))
    (local.set $n (call $read_buffer (global.get $agent_buf) (local.get $buf) (local.get $n)))
    (local.set $start (call $find_nth_call (local.get $buf) (local.get $n) (local.get $index)))
    (if (i32.eqz (local.get $start))
      (then
        (if (global.get $agent_buf)
          (then (drop (call $host_buffer_release (global.get $agent_buf))) (global.set $agent_buf (i32.const 0))))
        (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_requesting) (call $strlen (global.get $val_requesting)))
        (drop (call $submit_agent_turn (global.get $empty) (i32.const 0) (i32.const 1)))
        (return)))
    (local.set $end (local.get $start))
    (block $eline
      (loop $escan
        (br_if $eline (i32.ge_u (local.get $end) (local.get $n)))
        (if (i32.eq (i32.load8_u (i32.add (local.get $buf) (local.get $end))) (i32.const 10))
          (then (br $eline)))
        (local.set $end (i32.add (local.get $end) (i32.const 1)))
        (br $escan)))
    (local.set $tab1 (i32.add (local.get $start) (i32.const 5)))
    (block $t1
      (loop $s1
        (br_if $t1 (i32.ge_u (local.get $tab1) (local.get $end)))
        (if (i32.eq (i32.load8_u (i32.add (local.get $buf) (local.get $tab1))) (i32.const 9))
          (then (br $t1)))
        (local.set $tab1 (i32.add (local.get $tab1) (i32.const 1)))
        (br $s1)))
    (local.set $tab2 (i32.add (local.get $tab1) (i32.const 1)))
    (block $t2
      (loop $s2
        (br_if $t2 (i32.ge_u (local.get $tab2) (local.get $end)))
        (if (i32.eq (i32.load8_u (i32.add (local.get $buf) (local.get $tab2))) (i32.const 9))
          (then (br $t2)))
        (local.set $tab2 (i32.add (local.get $tab2) (i32.const 1)))
        (br $s2)))
    (call $set_num_state (global.get $key_agent_callindex) (call $strlen (global.get $key_agent_callindex)) (i32.add (local.get $index) (i32.const 1)))
    (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_tools) (call $strlen (global.get $val_tools)))
    (drop (call $submit_agent_tool
      (i32.add (local.get $buf) (i32.add (local.get $start) (i32.const 5)))
      (i32.sub (local.get $tab1) (i32.add (local.get $start) (i32.const 5)))
      (i32.add (local.get $buf) (i32.add (local.get $tab1) (i32.const 1)))
      (i32.sub (local.get $tab2) (i32.add (local.get $tab1) (i32.const 1)))
      (i32.add (local.get $buf) (i32.add (local.get $tab2) (i32.const 1)))
      (i32.sub (local.get $end) (i32.add (local.get $tab2) (i32.const 1))))))

  (func $on_completion (param $env i32) (param $envn i32)
    (local $op i32) (local $opn i32) (local $handle i32) (local $buf i32) (local $n i32)
    (local $text i32) (local $textn i32) (local $start i32) (local $index i32) (local $sess i32) (local $sessn i32)
    (local $tmp i32) (local $tmp2 i32)
    (local.set $opn (call $json_copy_str (local.get $env) (local.get $envn) (global.get $field_op) (call $strlen (global.get $field_op)) (i32.const 108000)))
    (local.set $op (i32.const 108000))
    (local.set $handle (call $json_int (local.get $env) (local.get $envn) (global.get $field_payload) (call $strlen (global.get $field_payload)) (i32.const 0)))
    (local.set $sess (call $app_alloc (i32.add (local.get $envn) (i32.const 1))))
    (if (local.get $sess)
      (then (local.set $sessn (call $json_copy_str (local.get $env) (local.get $envn) (global.get $field_session) (call $strlen (global.get $field_session)) (local.get $sess)))))
    (if (i32.gt_u (local.get $sessn) (i32.const 0))
      (then (call $set_str_state (global.get $key_agent_session) (call $strlen (global.get $key_agent_session)) (local.get $sess) (local.get $sessn))))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_agent_turn))
      (then (call $handle_agent_response (local.get $handle) (local.get $env) (local.get $envn)) (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_agent_resume))
      (then (call $handle_agent_response (local.get $handle) (local.get $env) (local.get $envn)) (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_agent_tool))
      (then
        (local.set $index (call $state_num (global.get $key_agent_callindex) (call $strlen (global.get $key_agent_callindex)) (i32.const 0)))
        (call $process_call (local.get $index))
        (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_agent_connection))
      (then
        (local.set $n (call $host_buffer_size (local.get $handle)))
        (if (i32.lt_s (local.get $n) (i32.const 0)) (then (local.set $n (i32.const 0))))
        (local.set $buf (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
        (if (i32.eqz (local.get $buf)) (then (return)))
        (local.set $n (call $read_buffer (local.get $handle) (local.get $buf) (local.get $n)))
        (local.set $sessn (i32.const 0))
        (local.set $tmp (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
        (if (local.get $tmp)
          (then (local.set $sessn (call $json_copy_str (local.get $buf) (local.get $n) (global.get $key_connection) (call $strlen (global.get $key_connection)) (local.get $tmp)))))
        (if (i32.gt_u (local.get $sessn) (i32.const 0))
          (then
            (call $set_str_state (global.get $key_agent_connection) (call $strlen (global.get $key_agent_connection)) (local.get $tmp) (local.get $sessn))
            (local.set $textn (i32.const 0))
            (local.set $tmp2 (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
            (if (local.get $tmp2)
              (then (local.set $textn (call $json_copy_str (local.get $buf) (local.get $n) (global.get $key_model) (call $strlen (global.get $key_model)) (local.get $tmp2)))))
            (if (i32.gt_u (local.get $textn) (i32.const 0))
              (then (call $set_str_state (global.get $key_agent_model) (call $strlen (global.get $key_agent_model)) (local.get $tmp2) (local.get $textn))))
            (call $set_str_state (global.get $key_connect_status) (call $strlen (global.get $key_connect_status)) (global.get $msg_connected_new) (call $strlen (global.get $msg_connected_new))))
          (else
            (local.set $textn (i32.const 0))
            (local.set $tmp2 (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
            (if (local.get $tmp2)
              (then (local.set $textn (call $json_copy_str (local.get $buf) (local.get $n) (global.get $field_error) (call $strlen (global.get $field_error)) (local.get $tmp2)))))
            (if (i32.gt_u (local.get $textn) (i32.const 0))
              (then (call $set_str_state (global.get $key_connect_status) (call $strlen (global.get $key_connect_status)) (local.get $tmp2) (local.get $textn)))
              (else (call $set_str_state (global.get $key_connect_status) (call $strlen (global.get $key_connect_status)) (global.get $msg_connect_failed) (call $strlen (global.get $msg_connect_failed)))))))
        (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_source_commit))
      (then
        (local.set $n (call $host_buffer_size (local.get $handle)))
        (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
        (local.set $buf (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
        (if (i32.eqz (local.get $buf)) (then (return)))
        (local.set $n (call $read_buffer (local.get $handle) (local.get $buf) (local.get $n)))
        (local.set $index (call $json_int (local.get $buf) (local.get $n) (global.get $field_revision) (call $strlen (global.get $field_revision)) (i32.const 0)))
        (if (i32.gt_s (local.get $index) (i32.const 0))
          (then
            (local.set $textn (call $write_u32 (i32.const 111000) (local.get $index)))
            (call $add_line (global.get $msg_committed_rev) (call $strlen (global.get $msg_committed_rev)) (i32.const 111000) (local.get $textn))))
        (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_import_workspace))
      (then
        (local.set $n (call $host_buffer_size (local.get $handle)))
        (if (i32.lt_s (local.get $n) (i32.const 0)) (then (local.set $n (i32.const 0))))
        (local.set $buf (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
        (if (i32.eqz (local.get $buf)) (then (return)))
        (local.set $n (call $read_buffer (local.get $handle) (local.get $buf) (local.get $n)))
        (local.set $textn (i32.const 0))
        (local.set $tmp (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
        (if (local.get $tmp)
          (then (local.set $textn (call $json_copy_str (local.get $buf) (local.get $n) (global.get $field_error) (call $strlen (global.get $field_error)) (local.get $tmp)))))
        (if (i32.gt_u (local.get $textn) (i32.const 0))
          (then (call $add_line (global.get $msg_import_failed) (call $strlen (global.get $msg_import_failed)) (local.get $tmp) (local.get $textn))))
        (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_source_search))
      (then
        (local.set $n (call $host_buffer_size (local.get $handle)))
        (if (i32.lt_s (local.get $n) (i32.const 0)) (then (local.set $n (i32.const 0))))
        (local.set $buf (call $app_alloc (i32.add (local.get $n) (i32.const 1))))
        (if (i32.eqz (local.get $buf)) (then (return)))
        (local.set $n (call $read_buffer (local.get $handle) (local.get $buf) (local.get $n)))
        (if (local.get $n)
          (then
            (global.set $sel_start (call $json_int (local.get $buf) (local.get $n) (global.get $field_start) (call $strlen (global.get $field_start)) (i32.const 0)))
            (global.set $sel_end (call $json_int (local.get $buf) (local.get $n) (global.get $field_end) (call $strlen (global.get $field_end)) (global.get $sel_start)))
            (global.set $sel_line (call $json_int (local.get $buf) (local.get $n) (global.get $field_line) (call $strlen (global.get $field_line)) (i32.const 1)))
            (global.set $sel_col (call $json_int (local.get $buf) (local.get $n) (global.get $field_column) (call $strlen (global.get $field_column)) (i32.const 1)))))
        (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_run_draft))
      (then (call $add_line (i32.const 0) (i32.const 0) (global.get $msg_running) (call $strlen (global.get $msg_running))) (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_check_draft))
      (then (call $add_line (i32.const 0) (i32.const 0) (global.get $msg_build_passed) (call $strlen (global.get $msg_build_passed))) (return)))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_history_restore))
      (then (call $add_line (i32.const 0) (i32.const 0) (global.get $msg_restored_rev) (call $strlen (global.get $msg_restored_rev))))))

  (func $handle_agent_response (param $handle i32) (param $env i32) (param $envn i32)
    (local $buf i32) (local $n i32) (local $text i32) (local $textn i32) (local $call i32) (local $reason i32) (local $reasonn i32)
    (if (i32.eqz (call $agent_working)) (then (return)))
    (local.set $n (call $host_buffer_size (local.get $handle)))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $buf (call $app_alloc (local.get $n)))
    (if (i32.eqz (local.get $buf)) (then (return)))
    (local.set $n (call $read_buffer (local.get $handle) (local.get $buf) (local.get $n)))
    (local.set $text (call $find_prefixed_line (local.get $buf) (local.get $n) (global.get $tok_text)))
    (local.set $textn (global.get $str_len))
    (if (local.get $text)
      (then (call $add_line (global.get $prefix_agent) (call $strlen (global.get $prefix_agent)) (local.get $text) (local.get $textn))))
    (local.set $reason (call $find_prefixed_line (local.get $buf) (local.get $n) (global.get $tok_reason)))
    (local.set $reasonn (global.get $str_len))
    (if (local.get $reason)
      (then
        (if (i32.and
              (i32.eqz (call $str_cstr_eq (local.get $reason) (local.get $reasonn) (global.get $tok_complete)))
              (i32.eqz (call $str_cstr_eq (local.get $reason) (local.get $reasonn) (global.get $msg_cancelled))))
          (then (call $add_line (global.get $prefix_agent) (call $strlen (global.get $prefix_agent)) (local.get $reason) (local.get $reasonn))))))
    (local.set $call (call $find_nth_call (local.get $buf) (local.get $n) (i32.const 0)))
    (if (local.get $call)
      (then
        (if (global.get $agent_buf)
          (then (drop (call $host_buffer_release (global.get $agent_buf))) (global.set $agent_buf (i32.const 0))))
        (drop (call $host_buffer_retain (local.get $handle)))
        (global.set $agent_buf (local.get $handle))
        (call $set_num_state (global.get $key_agent_callindex) (call $strlen (global.get $key_agent_callindex)) (i32.const 0))
        (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_tools) (call $strlen (global.get $val_tools)))
        (call $process_call (i32.const 0)))
      (else
        (if (global.get $agent_buf)
          (then (drop (call $host_buffer_release (global.get $agent_buf))) (global.set $agent_buf (i32.const 0))))
        (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_idle) (call $strlen (global.get $val_idle)))
        (call $set_str_state (global.get $key_agent_activity) (call $strlen (global.get $key_agent_activity)) (global.get $empty) (i32.const 0)))))

  (func $on_progress (param $env i32) (param $envn i32)
    (local $handle i32) (local $buf i32) (local $n i32) (local $p i32) (local $len i32)
    (local.set $handle (call $json_int (local.get $env) (local.get $envn) (global.get $field_payload) (call $strlen (global.get $field_payload)) (i32.const 0)))
    (local.set $n (call $host_buffer_size (local.get $handle)))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $buf (call $app_alloc (local.get $n)))
    (if (i32.eqz (local.get $buf)) (then (return)))
    (local.set $n (call $read_buffer (local.get $handle) (local.get $buf) (local.get $n)))
    (local.set $p (call $find_prefixed_line (local.get $buf) (local.get $n) (global.get $tok_activity)))
    (local.set $len (global.get $str_len))
    (if (local.get $p)
      (then (call $set_str_state (global.get $key_agent_activity) (call $strlen (global.get $key_agent_activity)) (local.get $p) (local.get $len)))))

  (func $on_buffer (param $env i32) (param $envn i32)
    (local $doc i32) (local $docn i32) (local $handle i32) (local $n i32) (local $size i32) (local $fp i32)
    (local.set $docn (call $json_copy_str (local.get $env) (local.get $envn) (global.get $field_doc) (call $strlen (global.get $field_doc)) (i32.const 108000)))
    (local.set $doc (i32.const 108000))
    (local.set $handle (call $json_int (local.get $env) (local.get $envn) (global.get $field_payload) (call $strlen (global.get $field_payload)) (i32.const 0)))
    (if (call $str_cstr_eq (local.get $doc) (local.get $docn) (global.get $doc_source))
      (then
        (global.set $workspace_counter (call $json_int (local.get $env) (local.get $envn) (global.get $field_workspace) (call $strlen (global.get $field_workspace)) (global.get $workspace_counter)))
        (global.set $sel_line (call $json_int (local.get $env) (local.get $envn) (global.get $field_sel_line) (call $strlen (global.get $field_sel_line)) (global.get $sel_line)))
        (global.set $sel_col (call $json_int (local.get $env) (local.get $envn) (global.get $field_sel_col) (call $strlen (global.get $field_sel_col)) (global.get $sel_col)))
        (return)))
    (if (call $str_cstr_eq (local.get $doc) (local.get $docn) (global.get $doc_composer))
      (then
        (if (global.get $composer_handle) (then (drop (call $host_buffer_release (global.get $composer_handle)))))
        (global.set $composer_handle (local.get $handle))
        (drop (call $host_buffer_retain (local.get $handle)))
        (global.set $composer_len (call $host_buffer_size (local.get $handle)))
        (return)))
    (if (call $str_cstr_eq (local.get $doc) (local.get $docn) (global.get $doc_find))
      (then
        (local.set $size (call $host_buffer_size (local.get $handle)))
        (if (i32.gt_s (local.get $size) (i32.const 0))
          (then
            (local.set $fp (call $app_alloc (local.get $size)))
            (if (local.get $fp)
              (then
                (local.set $n (call $read_buffer (local.get $handle) (local.get $fp) (local.get $size)))
                (call $set_str_state (global.get $key_find) (call $strlen (global.get $key_find)) (local.get $fp) (local.get $n))
                (drop (call $submit_source_search (local.get $fp) (local.get $n))))))
          (else
            (call $set_str_state (global.get $key_find) (call $strlen (global.get $key_find)) (global.get $empty) (i32.const 0))
            (drop (call $submit_source_search (global.get $empty) (i32.const 0)))))
        (return))))

  (func $set_mode (param $p i32) (param $n i32)
    (if (i32.eqz (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $val_agent)))
      (then (call $set_str_state (global.get $key_ui_buffer_mode) (call $strlen (global.get $key_ui_buffer_mode)) (local.get $p) (local.get $n))))
    (call $set_str_state (global.get $key_ui_mode) (call $strlen (global.get $key_ui_mode)) (local.get $p) (local.get $n)))

  (func $mutating (param $p i32) (param $n i32) (result i32)
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $action_run)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_inc)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_reset)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $act_send)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (i32.const 21504)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_new)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_rename)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_rename_save)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_import)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_check)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_restart)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_undo)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_restore_data)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_recovery_open)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_soft_wrap)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_compact)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_source_commit)) (then (return (i32.const 1))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_recover)) (then (return (i32.const 1))))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_switch_prefix)) (then (return (i32.const 1))))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_restore_prefix)) (then (return (i32.const 1))))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_connect_prefix)) (then (return (i32.const 1))))
    (i32.const 0))

  (func $dispatch (param $p i32) (param $n i32)
    (local $rev i32) (local $v i32) (local $id i32) (local $q i32)
    (local $line i32) (local $end i32) (local $bar i32) (local $b2 i32) (local $b3 i32)
    (local $idp i32) (local $idn i32) (local $modelp i32) (local $modeln i32)
    (local $cp i32) (local $cn i32)
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_commands))
      (then
        (global.set $menu (select (i32.const 0) (i32.const 5) (i32.eq (global.get $menu) (i32.const 5))))
        (global.set $panel (i32.const 0))
        (global.set $command_length (i32.const 0))
        (return)))
    (if (global.get $read_only)
      (then (if (call $mutating (local.get $p) (local.get $n)) (then (return)))))
    (if (i32.eq (global.get $menu) (i32.const 5)) (then (global.set $menu (i32.const 0))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_project_toggle))
      (then (global.set $project_open (i32.eqz (global.get $project_open))) (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_project_file_prefix))
      (then
        (local.set $v (call $strlen (global.get $act_project_file_prefix)))
        (local.set $rev (call $json_num_at (i32.add (local.get $p) (local.get $v)) (i32.sub (local.get $n) (local.get $v)) (i32.const 0)))
        (call $req_begin (global.get $op_project_open))
        (call $sb_byte (i32.const 44))
        (call $sb_key (global.get $key_index))
        (call $sb_i32 (local.get $rev))
        (drop (call $req_end))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_next))
      (then (drop (call $submit_simple (global.get $op_project_next))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_prev))
      (then (drop (call $submit_simple (global.get $op_project_prev))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_create))
      (then (drop (call $submit_simple (global.get $op_project_create))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_move))
      (then (drop (call $submit_simple (global.get $op_project_move))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_delete))
      (then (drop (call $submit_simple (global.get $op_project_delete))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_branch_create))
      (then (drop (call $submit_simple (global.get $op_project_branch_create))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_branch_checkout))
      (then (drop (call $submit_simple (global.get $op_project_branch_checkout))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_branch_delete))
      (then (drop (call $submit_simple (global.get $op_project_branch_delete))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_agent_mode))
      (then (drop (call $submit_simple (global.get $op_project_agent_mode))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_download))
      (then (drop (call $submit_simple (global.get $op_project_download))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_project_tests))
      (then (drop (call $submit_simple (global.get $op_project_tests))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $action_ws))
      (then (global.set $panel (i32.const 0)) (global.set $menu (i32.const 1)) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $action_more))
      (then (global.set $panel (i32.const 0)) (global.set $menu (i32.const 4)) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $action_view))
      (then (global.set $menu (i32.const 0)) (call $set_mode (global.get $val_view) (call $strlen (global.get $val_view))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $action_edit))
      (then (global.set $menu (i32.const 0)) (call $set_mode (global.get $val_edit) (call $strlen (global.get $val_edit))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $action_agent))
      (then
        (if (global.get $mobile)
          (then (call $set_mode (global.get $val_agent) (call $strlen (global.get $val_agent))) (call $set_num_state (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.const 1)))
          (else
            (local.set $v (call $state_bool (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.const 1)))
            (call $set_num_state (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.eqz (local.get $v)))))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $action_run))
      (then (drop (call $submit_simple (global.get $op_run_draft))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_inc))
      (then
        (local.set $v (call $state_num (global.get $key_counter) (call $strlen (global.get $key_counter)) (i32.const 0)))
        (call $set_num_state (global.get $key_counter) (call $strlen (global.get $key_counter)) (i32.add (local.get $v) (i32.const 1)))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_reset))
      (then (call $set_num_state (global.get $key_counter) (call $strlen (global.get $key_counter)) (i32.const 0)) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $act_send))
      (then
        (if (global.get $recovery) (then (return)))
        (if (global.get $composer_handle)
          (then
            (local.set $cn (call $host_buffer_size (global.get $composer_handle)))
            (if (i32.gt_s (local.get $cn) (i32.const 0))
              (then
                (local.set $cp (call $app_alloc (local.get $cn)))
                (if (local.get $cp)
                  (then
                    (local.set $cn (call $read_buffer (global.get $composer_handle) (local.get $cp) (local.get $cn)))
                    (call $add_line (global.get $prefix_you) (call $strlen (global.get $prefix_you)) (local.get $cp) (local.get $cn))
                    (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_requesting) (call $strlen (global.get $val_requesting)))
                    (call $set_str_state (global.get $key_agent_activity) (call $strlen (global.get $key_agent_activity)) (global.get $msg_working) (call $strlen (global.get $msg_working)))
                    (drop (call $submit_agent_turn (local.get $cp) (local.get $cn) (i32.const 0)))
                  )
                )
              )
            )
            (drop (call $host_buffer_release (global.get $composer_handle)))
          )
          (else
            (call $add_line (global.get $prefix_you) (call $strlen (global.get $prefix_you)) (global.get $empty) (i32.const 0))
            (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_requesting) (call $strlen (global.get $val_requesting)))
            (call $set_str_state (global.get $key_agent_activity) (call $strlen (global.get $key_agent_activity)) (global.get $msg_working) (call $strlen (global.get $msg_working)))
            (drop (call $submit_agent_turn (global.get $empty) (i32.const 0) (i32.const 0)))
          )
        )
        (global.set $composer_handle (i32.const 0))
        (global.set $composer_len (i32.const 0))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (i32.const 21504))
      (then
        (drop (call $submit_simple (global.get $op_agent_cancel)))
        (call $add_line (global.get $prefix_agent) (call $strlen (global.get $prefix_agent)) (global.get $msg_cancelled) (call $strlen (global.get $msg_cancelled)))
        (if (global.get $agent_buf)
          (then
            (drop (call $host_buffer_release (global.get $agent_buf)))
            (global.set $agent_buf (i32.const 0))))
        (call $set_num_state (global.get $key_agent_callindex) (call $strlen (global.get $key_agent_callindex)) (i32.const 0))
        (call $set_str_state (global.get $key_agent_activity) (call $strlen (global.get $key_agent_activity)) (global.get $empty) (i32.const 0))
        (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_idle) (call $strlen (global.get $val_idle)))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_check))
      (then (global.set $menu (i32.const 0)) (drop (call $submit_simple (global.get $op_check_draft))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_restart))
      (then (global.set $menu (i32.const 0)) (drop (call $submit_simple (global.get $op_run_draft))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_new))
      (then (global.set $menu (i32.const 0)) (drop (call $submit_simple (global.get $op_new_workspace))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_rename))
      (then (global.set $menu (i32.const 0)) (call $set_num_state (global.get $key_ui_dialog) (call $strlen (global.get $key_ui_dialog)) (i32.const 1)) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_rename_cancel))
      (then (call $set_num_state (global.get $key_ui_dialog) (call $strlen (global.get $key_ui_dialog)) (i32.const 0)) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_rename_save))
      (then
        (call $set_num_state (global.get $key_ui_dialog) (call $strlen (global.get $key_ui_dialog)) (i32.const 0))
        (drop (call $submit_simple (global.get $op_rename_workspace)))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_export))
      (then (global.set $menu (i32.const 0)) (drop (call $submit_simple (global.get $op_export_workspace))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_import))
      (then (global.set $menu (i32.const 0)) (drop (call $submit_simple (global.get $op_import_workspace))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_history))
      (then (global.set $menu (i32.const 0)) (global.set $panel (i32.const 1)) (drop (call $submit_simple (global.get $op_history_list))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_settings))
      (then (global.set $menu (i32.const 0)) (global.set $panel (i32.const 2)) (drop (call $submit_simple (global.get $op_open_settings))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_activity))
      (then (global.set $menu (i32.const 0)) (global.set $panel (i32.const 3)) (drop (call $submit_simple (global.get $op_activity_list))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_clear_activity))
      (then (drop (call $submit_simple (global.get $op_activity_clear))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $act_close_agent))
      (then
        (if (i32.eq (call $mode) (i32.const 2))
          (then
            (local.set $v (call $buffer_mode))
            (call $set_mode (local.get $v) (call $strlen (local.get $v)))))
        (call $set_num_state (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.const 0))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_close_panel))
      (then (global.set $menu (i32.const 0)) (global.set $panel (i32.const 0)) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_recovery_open))
      (then (global.set $menu (i32.const 0)) (drop (call $submit_simple (global.get $op_recover))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_restore_data))
      (then
        (global.set $menu (i32.const 0))
        (if (i32.gt_s (global.get $active_revision) (i32.const 1))
          (then (drop (call $submit_restore (i32.const 0) (i32.const 1)))))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_undo))
      (then
        (global.set $menu (i32.const 0))
        (if (i32.gt_s (global.get $active_revision) (i32.const 1))
          (then (drop (call $submit_restore (i32.const 0) (i32.const 0)))))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_compact))
      (then
        (global.set $menu (i32.const 0))
        (local.set $v (call $state_bool (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.const 1)))
        (call $set_num_state (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.eqz (local.get $v)))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_soft_wrap))
      (then
        (local.set $v (call $state_bool (global.get $key_ui_softwrap) (call $strlen (global.get $key_ui_softwrap)) (i32.const 0)))
        (call $set_num_state (global.get $key_ui_softwrap) (call $strlen (global.get $key_ui_softwrap)) (i32.eqz (local.get $v)))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $op_source_commit))
      (then (drop (call $submit_simple (global.get $op_source_commit))) (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $act_find))
      (then (call $set_mode (global.get $val_edit) (call $strlen (global.get $val_edit))) (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_switch_prefix))
      (then
        (local.set $rev (call $json_num_at (i32.add (local.get $p) (i32.const 8)) (i32.sub (local.get $n) (i32.const 8)) (i32.const 0)))
        (drop (call $submit_switch (local.get $rev)))
        (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_restore_prefix))
      (then
        (local.set $rev (call $json_num_at (i32.add (local.get $p) (i32.const 8)) (i32.sub (local.get $n) (i32.const 8)) (i32.const 0)))
        (drop (call $submit_restore (local.get $rev) (i32.const 0)))
        (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_diff_prefix))
      (then
        (local.set $rev (call $json_num_at (i32.add (local.get $p) (i32.const 5)) (i32.sub (local.get $n) (i32.const 5)) (i32.const 0)))
        (drop (call $submit_diff (local.get $rev)))
        (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_model_prefix))
      (then
        (local.set $rev (call $json_num_at (i32.add (local.get $p) (i32.const 6)) (i32.sub (local.get $n) (i32.const 6)) (i32.const 0)))
        (local.set $q (call $state_str (global.get $key_host_models) (call $strlen (global.get $key_host_models)) (global.get $empty) (i32.const 0)))
        (local.set $line (call $line_at (local.get $q) (global.get $str_len) (local.get $rev)))
        (block $model_done
          (br_if $model_done (i32.lt_s (local.get $line) (i32.const 0)))
          (local.set $end (call $line_end (local.get $q) (global.get $str_len) (local.get $line)))
          (local.set $bar (call $bar_at (local.get $q) (local.get $line) (local.get $end)))
          (br_if $model_done (i32.ge_u (local.get $bar) (local.get $end)))
          (local.set $b2 (call $bar_at (local.get $q) (i32.add (local.get $bar) (i32.const 1)) (local.get $end)))
          (br_if $model_done (i32.ge_u (local.get $b2) (local.get $end)))
          (local.set $b3 (call $bar_at (local.get $q) (i32.add (local.get $b2) (i32.const 1)) (local.get $end)))
          (br_if $model_done (i32.ge_u (local.get $b3) (local.get $end)))
          (local.set $idp (i32.add (local.get $q) (i32.add (local.get $bar) (i32.const 1))))
          (local.set $idn (i32.sub (local.get $b2) (i32.add (local.get $bar) (i32.const 1))))
          (local.set $modelp (i32.add (local.get $q) (i32.add (local.get $b3) (i32.const 1))))
          (local.set $modeln (i32.sub (local.get $end) (i32.add (local.get $b3) (i32.const 1))))
          (call $set_str_state (global.get $key_agent_model) (call $strlen (global.get $key_agent_model)) (local.get $modelp) (local.get $modeln))
          (call $set_str_state (global.get $key_agent_session) (call $strlen (global.get $key_agent_session)) (global.get $empty) (i32.const 0))
          (call $set_str_state (global.get $key_agent_connection) (call $strlen (global.get $key_agent_connection)) (local.get $idp) (local.get $idn)))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_connect_provider))
      (then (drop (call $submit_connection)) (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_provider_prefix))
      (then
        (local.set $v (call $json_num_at (i32.add (local.get $p) (i32.const 9)) (i32.sub (local.get $n) (i32.const 9)) (i32.const 0)))
        (if (i32.le_u (local.get $v) (i32.const 9))
          (then (global.set $sel_provider (local.get $v))))
        (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_connect_prefix))
      (then
        (local.set $id (call $json_num_at (i32.add (local.get $p) (i32.const 8)) (i32.sub (local.get $n) (i32.const 8)) (i32.const 0)))
        (local.set $q (call $state_str (global.get $key_host_connections) (call $strlen (global.get $key_host_connections)) (global.get $empty) (i32.const 0)))
        (local.set $line (call $line_at (local.get $q) (global.get $str_len) (local.get $id)))
        (block $connect_done
          (br_if $connect_done (i32.lt_s (local.get $line) (i32.const 0)))
          (local.set $end (call $line_end (local.get $q) (global.get $str_len) (local.get $line)))
          (local.set $bar (call $bar_at (local.get $q) (local.get $line) (local.get $end)))
          (br_if $connect_done (i32.ge_u (local.get $bar) (local.get $end)))
          (local.set $b2 (call $bar_at (local.get $q) (i32.add (local.get $bar) (i32.const 1)) (local.get $end)))
          (br_if $connect_done (i32.ge_u (local.get $b2) (local.get $end)))
          (local.set $idp (i32.add (local.get $q) (i32.add (local.get $bar) (i32.const 1))))
          (local.set $idn (i32.sub (local.get $b2) (i32.add (local.get $bar) (i32.const 1))))
          (call $set_str_state (global.get $key_agent_connection) (call $strlen (global.get $key_agent_connection)) (local.get $idp) (local.get $idn)))
        (call $set_str_state (global.get $key_agent_model) (call $strlen (global.get $key_agent_model)) (global.get $empty) (i32.const 0))
        (call $set_str_state (global.get $key_agent_session) (call $strlen (global.get $key_agent_session)) (global.get $empty) (i32.const 0))
        (return)))
    (if (call $starts_with (local.get $p) (local.get $n) (global.get $act_diag_prefix))
      (then
        (local.set $rev (call $json_num_at (i32.add (local.get $p) (i32.const 5)) (i32.sub (local.get $n) (i32.const 5)) (i32.const 0)))
        (global.set $sel_start (local.get $rev))
        (global.set $sel_end (local.get $rev))
        (call $set_mode (global.get $val_edit) (call $strlen (global.get $val_edit)))
        (return))))

  (func $on_input (param $env i32) (param $envn i32)
    (local $n i32) (local $p i32) (local $key i32) (local $key_len i32)
    (local.set $p (call $app_alloc (i32.add (local.get $envn) (i32.const 1))))
    (if (i32.eqz (local.get $p)) (then (return)))
    (local.set $n (call $json_copy_str (local.get $env) (local.get $envn) (global.get $field_value) (call $strlen (global.get $field_value)) (local.get $p)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $act_find))
      (then
        (local.set $key (call $app_alloc (i32.add (local.get $envn) (i32.const 1))))
        (if (local.get $key)
          (then
            (local.set $key_len (call $json_copy_str (local.get $env) (local.get $envn) (global.get $field_browser_event)
              (call $strlen (global.get $field_browser_event)) (local.get $key)))
            (if (call $str_cstr_eq (local.get $key) (local.get $key_len) (global.get $event_keydown))
              (then
                (global.set $menu (i32.const 0))
                (global.set $panel (i32.const 0))
                (global.set $find_focused (i32.const 1))))))))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $id_command_query))
      (then
        (if (i32.eq (global.get $menu) (i32.const 5))
          (then
            (local.set $n (call $json_copy_str (local.get $env) (local.get $envn) (global.get $field_input_text) (call $strlen (global.get $field_input_text)) (local.get $p)))
            (global.set $command_length (local.get $n))
            (if (i32.le_u (local.get $n) (i32.const 384))
              (then (memory.copy (global.get $command_buffer) (local.get $p) (local.get $n)))
              (else (global.set $command_length (i32.const 0))))))
        (return)))
    (if (call $str_cstr_eq (local.get $p) (local.get $n) (global.get $act_command_enter))
      (then
        (if (i32.and (i32.eq (global.get $menu) (i32.const 5)) (i32.ne (global.get $first_command) (i32.const 0)))
          (then (call $dispatch (global.get $first_command) (call $strlen (global.get $first_command)))))
        (return)))
    (call $dispatch (local.get $p) (local.get $n)))

  (func $on_boot (param $env i32) (param $envn i32)
    (if (i32.lt_s (call $host_state_size (global.get $key_ui_mode) (call $strlen (global.get $key_ui_mode))) (i32.const 0))
      (then (call $set_mode (global.get $val_view) (call $strlen (global.get $val_view)))))
    (if (i32.lt_s (call $host_state_size (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open))) (i32.const 0))
      (then (call $set_num_state (global.get $key_ui_agent_open) (call $strlen (global.get $key_ui_agent_open)) (i32.const 1))))
    (if (i32.lt_s (call $host_state_size (global.get $key_counter) (call $strlen (global.get $key_counter))) (i32.const 0))
      (then (call $set_num_state (global.get $key_counter) (call $strlen (global.get $key_counter)) (i32.const 0))))
    (if (i32.lt_s (call $host_state_size (global.get $key_agent_status) (call $strlen (global.get $key_agent_status))) (i32.const 0))
      (then (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_idle) (call $strlen (global.get $val_idle)))))
    (global.set $workspace_counter (call $json_int (local.get $env) (local.get $envn) (global.get $field_workspace) (call $strlen (global.get $field_workspace)) (i32.const 1)))
    (global.set $active_revision (call $json_int (local.get $env) (local.get $envn) (global.get $field_active) (call $strlen (global.get $field_active)) (i32.const 0)))
    (global.set $recovery (call $state_bool (global.get $key_host_recovery) (call $strlen (global.get $key_host_recovery)) (i32.const 0)))
    (global.set $read_only (call $state_bool (global.get $key_host_readonly) (call $strlen (global.get $key_host_readonly)) (i32.const 0)))
    (if (i32.and (i32.eqz (global.get $read_only))
          (call $json_int (local.get $env) (local.get $envn) (global.get $field_workspace_opened) (call $strlen (global.get $field_workspace_opened)) (i32.const 0)))
      (then
        (if (call $agent_working)
          (then
            (call $add_line (i32.const 0) (i32.const 0) (global.get $msg_agent_interrupted) (call $strlen (global.get $msg_agent_interrupted)))
            (call $set_num_state (global.get $key_agent_callindex) (call $strlen (global.get $key_agent_callindex)) (i32.const 0))
            (call $set_str_state (global.get $key_agent_session) (call $strlen (global.get $key_agent_session)) (global.get $empty) (i32.const 0))
            (call $set_str_state (global.get $key_agent_activity) (call $strlen (global.get $key_agent_activity)) (global.get $empty) (i32.const 0))
            (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_idle) (call $strlen (global.get $val_idle)))))))
    (global.set $mobile (i32.le_u (call $json_int (local.get $env) (local.get $envn) (global.get $field_width) (call $strlen (global.get $field_width)) (i32.const 1280)) (i32.const 760))))

  (func $on_resume (param $env i32) (param $envn i32)
    (local $op i32) (local $opn i32)
    (global.set $workspace_counter (call $json_int (local.get $env) (local.get $envn) (global.get $field_workspace) (call $strlen (global.get $field_workspace)) (global.get $workspace_counter)))
    (global.set $active_revision (call $json_int (local.get $env) (local.get $envn) (global.get $field_active) (call $strlen (global.get $field_active)) (global.get $active_revision)))
    (global.set $recovery (call $state_bool (global.get $key_host_recovery) (call $strlen (global.get $key_host_recovery)) (i32.const 0)))
    (global.set $read_only (call $state_bool (global.get $key_host_readonly) (call $strlen (global.get $key_host_readonly)) (i32.const 0)))
    (if (global.get $read_only) (then (return)))
    (if (global.get $recovery) (then (return)))
    (local.set $opn (call $json_copy_str (local.get $env) (local.get $envn) (global.get $field_op) (call $strlen (global.get $field_op)) (i32.const 108000)))
    (local.set $op (i32.const 108000))
    (if (call $str_cstr_eq (local.get $op) (local.get $opn) (global.get $op_agent_tool))
      (then
        (if (i32.eqz (call $agent_working)) (then (return)))
        (if (global.get $agent_buf)
          (then
            (local.set $opn (call $state_num (global.get $key_agent_callindex) (call $strlen (global.get $key_agent_callindex)) (i32.const 0)))
            (call $process_call (local.get $opn)))
          (else
            (call $set_str_state (global.get $key_agent_status) (call $strlen (global.get $key_agent_status)) (global.get $val_requesting) (call $strlen (global.get $val_requesting)))
            (drop (call $submit_agent_turn (global.get $empty) (i32.const 0) (i32.const 1))))))))

  (func $on_viewport (param $env i32) (param $envn i32)
    (global.set $mobile (i32.le_u (call $json_int (local.get $env) (local.get $envn) (global.get $field_width) (call $strlen (global.get $field_width)) (i32.const 1280)) (i32.const 760))))

  (func $app_event (export "app_event") (param $kind i32) (param $payload i32) (param $len i32) (result i32)
    (local $status i32)
    (local.set $status (call $run_event (local.get $kind) (local.get $payload) (local.get $len)))
    (global.set $heap (i32.const 155648))
    (local.get $status))

  (func $run_event (param $kind i32) (param $payload i32) (param $len i32) (result i32)
    (global.set $out_ptr (i32.const 0))
    (global.set $out_len (i32.const 0))
    (global.set $out_capacity (i32.const 0))
    (global.set $sb_base (i32.const 0))
    (global.set $sb_len (i32.const 0))
    (global.set $sb_capacity (i32.const 0))
    (if (i32.eq (local.get $kind) (i32.const 0)) (then (call $on_boot (local.get $payload) (local.get $len))))
    (if (i32.eq (local.get $kind) (i32.const 1)) (then (call $on_input (local.get $payload) (local.get $len))))
    (if (i32.eq (local.get $kind) (i32.const 2)) (then (call $on_buffer (local.get $payload) (local.get $len))))
    (if (i32.eq (local.get $kind) (i32.const 3)) (then (call $on_progress (local.get $payload) (local.get $len))))
    (if (i32.eq (local.get $kind) (i32.const 4)) (then (call $on_completion (local.get $payload) (local.get $len))))
    (if (i32.eq (local.get $kind) (i32.const 5)) (then (call $on_viewport (local.get $payload) (local.get $len))))
    (if (i32.eq (local.get $kind) (i32.const 6)) (then (call $on_resume (local.get $payload) (local.get $len))))
    (if (i32.eq (local.get $kind) (i32.const 7)) (then (global.set $recovery (i32.const 1)) (global.set $read_only (call $state_bool (global.get $key_host_readonly) (call $strlen (global.get $key_host_readonly)) (i32.const 0)))))
    (call $out_reserve (i32.const 24576))
    (call $render)
    (if (i32.lt_s (call $host_render (global.get $out_ptr) (global.get $out_len)) (i32.const 0))
      (then (return (i32.const -1))))
    (i32.const 0))
)












